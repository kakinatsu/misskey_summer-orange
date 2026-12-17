#!/bin/bash
# summer-orange 独自: 本番のイメージ差し替えスクリプト
# 配置先: /opt/misskey/deploy.sh (root:root 755)
#
# 2段階で動く。
#  1. deploy ユーザーとして SSH の強制コマンドから呼ばれる。SSH_ORIGINAL_COMMAND を検証し、sudo で自分を root として呼び直す。
#  2. root として、DB バックアップ → .env の MISSKEY_IMAGE 差し替え → 起動 → 版の確認 を行う。
#     確認に失敗したら、前のイメージに戻す(DB は戻さない。必要ならバックアップから手で戻す)。
#     ただし新しい版でマイグレーションが適用されていたら、旧イメージが新スキーマで動くのを避けるため自動では戻さない。
set -euo pipefail

SELF=/opt/misskey/deploy.sh
APP_DIR=/opt/misskey
ENV_FILE="$APP_DIR/.env"
BACKUP_DIR=/var/backups/misskey
KEEP_BACKUPS=7
DB_NAME=misskey
HEALTH_URL=http://127.0.0.1:3000/api/meta
HEALTH_TIMEOUT=300
LOG=/var/log/misskey-deploy.log

IMAGE_RE='^ghcr\.io/kakinatsu/misskey-so@sha256:[0-9a-f]{64}$'
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+\+so\.[0-9]+$'

validate() {
	[[ "$1" =~ $IMAGE_RE ]] || { echo "invalid image: $1" >&2; exit 2; }
	[[ "$2" =~ $VERSION_RE ]] || { echo "invalid version: $2" >&2; exit 2; }
}

# --- 段階1: deploy ユーザー ---
if [ "$(id -u)" -ne 0 ]; then
	# 引数はちょうど2つ(イメージ、版)だけを受け付ける
	read -r -a args <<< "${SSH_ORIGINAL_COMMAND:-}"
	[ "${#args[@]}" -eq 2 ] || { echo "usage: <image@digest> <version>" >&2; exit 2; }
	validate "${args[0]}" "${args[1]}"
	exec sudo -n "$SELF" "${args[0]}" "${args[1]}"
fi

# --- 段階2: root ---
[ "$#" -eq 2 ] || { echo "usage: $SELF <image@digest> <version>" >&2; exit 2; }
IMAGE="$1"
VERSION="$2"
validate "$IMAGE" "$VERSION"

exec 9>/run/misskey-deploy.lock
flock -n 9 || { echo "another deploy is running" >&2; exit 3; }

exec > >(tee -a "$LOG") 2>&1
echo "=== $(date -Is) deploy start: $VERSION ($IMAGE)"

cd "$APP_DIR"
PREV="$(sed -n 's/^MISSKEY_IMAGE=//p' "$ENV_FILE" | head -n1)"
echo "current: ${PREV:-<none>}"
if [ "$PREV" = "$IMAGE" ]; then
	echo "already running this image; nothing to do"
	exit 0
fi

echo "--- pull"
docker pull "$IMAGE"

echo "--- backup"
install -d -m 700 "$BACKUP_DIR"
dump="$BACKUP_DIR/misskey-$(date +%Y%m%d-%H%M%S)-before-${VERSION//+/-}.dump"
sudo -u postgres pg_dump -Fc "$DB_NAME" > "$dump.tmp"
mv "$dump.tmp" "$dump"
chmod 600 "$dump"
echo "backup: $dump ($(du -h "$dump" | cut -f1))"
# 古い自動バックアップを消す(このスクリプトが作ったものだけ)
ls -1t "$BACKUP_DIR"/misskey-*-before-*.dump 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f --

set_image() {
	local tmp="$ENV_FILE.tmp"
	grep -v '^MISSKEY_IMAGE=' "$ENV_FILE" > "$tmp" || true
	echo "MISSKEY_IMAGE=$1" >> "$tmp"
	chmod 644 "$tmp"
	mv "$tmp" "$ENV_FILE"
}

healthy() {
	local deadline=$((SECONDS + HEALTH_TIMEOUT)) got
	while [ $SECONDS -lt $deadline ]; do
		got="$(curl -fsS -m 5 -X POST -H 'Content-Type: application/json' -d '{}' "$HEALTH_URL" 2>/dev/null \
			| grep -o '"version":"[^"]*"' | head -n1 | cut -d'"' -f4 || true)"
		if [ "$got" = "$1" ]; then return 0; fi
		sleep 5
	done
	echo "health check failed (last version seen: ${got:-none})"
	return 1
}

migration_count() {
	sudo -u postgres psql -tAc 'SELECT count(*) FROM migrations' "$DB_NAME"
}

echo "--- switch"
MIGRATIONS_BEFORE="$(migration_count)"
echo "migrations applied before: $MIGRATIONS_BEFORE"
cp -p "$ENV_FILE" "$ENV_FILE.prev"
set_image "$IMAGE"
docker compose up -d web

if healthy "$VERSION"; then
	echo "=== $(date -Is) deploy ok: $VERSION"
	exit 0
fi

MIGRATIONS_AFTER="$(migration_count)"
if [ "$MIGRATIONS_AFTER" != "$MIGRATIONS_BEFORE" ]; then
	echo "=== $(date -Is) deploy FAILED after migrations were applied ($MIGRATIONS_BEFORE -> $MIGRATIONS_AFTER)."
	echo "Not rolling back automatically: the previous image may not work with the new schema."
	echo "To roll back fully: stop web, restore DB from $dump, then restore .env.prev and up -d."
	exit 1
fi

echo "--- rollback to previous image"
cp -p "$ENV_FILE.prev" "$ENV_FILE"
docker compose up -d web
echo "=== $(date -Is) deploy FAILED: rolled back image to ${PREV:-<none>}. DB was NOT rolled back; backup: $dump"
exit 1
