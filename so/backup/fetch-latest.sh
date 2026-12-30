#!/bin/bash
# summer-orange 独自: R2 から最新の日次バックアップを取り、復号して壊れていないかを確かめる
# 使う場所: テスト環境(リリース前の確認で、本番 DB の代わりにこれを復元する)
#
# 使い方: fetch-latest.sh <age の秘密鍵ファイル> <出力先ディレクトリ>
# 必要な環境変数(読み取り専用トークン。rclone の環境変数設定):
#   RCLONE_CONFIG_R2BACKUP_TYPE=s3
#   RCLONE_CONFIG_R2BACKUP_PROVIDER=Cloudflare
#   RCLONE_CONFIG_R2BACKUP_ENDPOINT=https://<アカウントID>.r2.cloudflarestorage.com
#   RCLONE_CONFIG_R2BACKUP_ACCESS_KEY_ID=...
#   RCLONE_CONFIG_R2BACKUP_SECRET_ACCESS_KEY=...
#   R2_SRC=r2backup:<バケット名>
#
# 出力先に misskey.dump と config.tar.gz ができる。最後に、どのバックアップを使ったかを表示する。
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: $0 <age-identity-file> <out-dir>" >&2; exit 2; }
KEY="$1"
OUT="$2"
: "${R2_SRC:?R2_SRC is required (e.g. r2backup:misskey-backup)}"

# 最新の daily/<日時>/ のうち、ダンプまで届いているもの(ダンプは最後に送られる)
latest="$(rclone lsf --files-only -R --include '*/misskey.dump.age' "$R2_SRC/daily/" | sort | tail -n1)"
[ -n "$latest" ] || { echo "no backup found" >&2; exit 1; }
stamp="${latest%%/*}"

install -d -m 700 "$OUT"
for f in SHA256SUMS config.tar.gz.age misskey.dump.age; do
	rclone copyto "$R2_SRC/daily/$stamp/$f" "$OUT/$f"
done
for f in config.tar.gz misskey.dump; do
	age -d -i "$KEY" -o "$OUT/$f" "$OUT/$f.age"
	rm -f "$OUT/$f.age"
done
(cd "$OUT" && sha256sum -c SHA256SUMS)
chmod 600 "$OUT"/*
echo "fetched: daily/$stamp -> $OUT"
