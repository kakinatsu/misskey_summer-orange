#!/bin/bash
# summer-orange 独自: 本番 DB と設定ファイルの日次バックアップ
# 配置先: /opt/misskey/backup.sh (root:root 755)
# 起動: misskey-backup.timer → misskey-backup.service(設定は /etc/misskey-backup.env)
#
# 流れ:
#  1. pg_dump -Fc でダンプを取り、pg_restore --list で読めることを確かめる
#  2. 設定ファイルを tar で固める
#  3. age で暗号化する(サーバーには公開鍵だけを置く。秘密鍵はサーバーに置かない)
#  4. R2 のバックアップ用バケットの daily/<日時>/ へ送る(ダンプは最後に送る)
#  5. サーバー上には暗号化前のものを BACKUP_DIR に置き、直近 KEEP_LOCAL 日分を残す
#
# deploy.sh のダンプ(/var/backups/misskey/misskey-*-before-*.dump)とはディレクトリを分けている。
# 互いの世代管理が相手のファイルを消さないようにするため。
set -euo pipefail

: "${BACKUP_DIR:=/var/backups/misskey/daily}"
: "${KEEP_LOCAL:=7}"
: "${DB_NAME:=misskey}"
: "${RCLONE_DEST:?RCLONE_DEST is required (e.g. r2backup:misskey-backup)}"
: "${AGE_RECIPIENT:?AGE_RECIPIENT is required (age public key, age1...)}"
: "${CONFIG_FILES:=/opt/misskey/compose.yml /opt/misskey/.env /opt/misskey-cfg/default.yml /etc/nginx/conf.d/misskey.conf /opt/misskey/deploy.sh /opt/misskey/backup.sh}"

# DB に触るのはこの関数だけにする。
# Docker 化の段階2(PG もコンテナ)では、ここを `docker compose -f /opt/misskey/compose.yml exec -T db pg_dump -U ... -Fc ...` に差し替える。
db_dump() {
	sudo -u postgres pg_dump -Fc "$DB_NAME"
}

exec 9>/run/misskey-backup.lock
flock -n 9 || { echo "another backup is running" >&2; exit 3; }

stamp="$(date +%Y%m%d-%H%M%S)"
dir="$BACKUP_DIR/$stamp"
install -d -m 700 "$BACKUP_DIR"
install -d -m 700 "$dir.tmp"
trap 'rm -rf "$dir.tmp"' EXIT

echo "=== $(date -Is) backup start: $stamp"

echo "--- dump"
db_dump > "$dir.tmp/misskey.dump"
pg_restore --list "$dir.tmp/misskey.dump" > /dev/null
echo "dump: $(du -h "$dir.tmp/misskey.dump" | cut -f1)"

echo "--- config"
missing=0
existing=()
for f in $CONFIG_FILES; do
	if [ -e "$f" ]; then existing+=("$f"); else echo "missing: $f" >&2; missing=1; fi
done
tar -czf "$dir.tmp/config.tar.gz" --absolute-names "${existing[@]}"

(cd "$dir.tmp" && sha256sum misskey.dump config.tar.gz > SHA256SUMS)
chmod 600 "$dir.tmp"/*
mv "$dir.tmp" "$dir"
trap - EXIT

echo "--- upload"
up="$(mktemp -d)"
trap 'rm -rf "$up"' EXIT
# R2 へは暗号化したものだけを送る。SHA256SUMS は暗号化前の中身のもの(戻したあとの確認用)
for f in config.tar.gz misskey.dump; do
	age -r "$AGE_RECIPIENT" -o "$up/$f.age" "$dir/$f"
done
cp "$dir/SHA256SUMS" "$up/SHA256SUMS"
files=(SHA256SUMS config.tar.gz.age misskey.dump.age)
# ダンプを最後に送る。確認ワークフローはダンプの有無で成否を見るので、途中で失敗した回は「無し」に見える
for f in "${files[@]}"; do
	rclone copyto --s3-no-check-bucket --retries 5 "$up/$f" "$RCLONE_DEST/daily/$stamp/$f"
done
echo "uploaded: $RCLONE_DEST/daily/$stamp/"

echo "--- rotate local"
ls -1d "$BACKUP_DIR"/[0-9]*-[0-9]* 2>/dev/null | grep -v '\.tmp$' | sort -r | tail -n +$((KEEP_LOCAL + 1)) | xargs -r rm -rf --

if [ "$missing" -ne 0 ]; then
	echo "=== $(date -Is) backup done with missing config files"
	exit 1
fi
echo "=== $(date -Is) backup ok: $stamp"
