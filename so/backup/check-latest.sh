#!/bin/bash
# summer-orange 独自: R2 にある最新の日次バックアップが新しいかを確かめる
# 使う場所: so: Backup check(毎朝)と so: Deploy to production(反映前の関門)
#
# 必要な環境変数:
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY  読み取り専用の R2 トークン
#   R2_ENDPOINT  https://<アカウントID>.r2.cloudflarestorage.com
#   R2_BUCKET    バックアップ用バケット名
# 任意: MAX_AGE_HOURS(既定 26)、MIN_DUMP_BYTES(既定 50000000)
#
# 直近 MAX_AGE_HOURS 時間以内に MIN_DUMP_BYTES 以上の daily/<日時>/misskey.dump.age が無ければ exit 1。
# GITHUB_STEP_SUMMARY があれば、結果を表で書き出す。
set -euo pipefail

: "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
: "${MAX_AGE_HOURS:=26}"
: "${MIN_DUMP_BYTES:=50000000}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"

summary() { [ -n "${GITHUB_STEP_SUMMARY:-}" ] && printf '%s\n' "$@" >> "$GITHUB_STEP_SUMMARY" || true; }
fail() { echo "::error::$1"; summary "**バックアップの確認に失敗:** $1"; exit 1; }

objects="$(aws s3api list-objects-v2 --endpoint-url "$R2_ENDPOINT" --bucket "$R2_BUCKET" --prefix daily/ \
	--query 'Contents[].{k:Key,s:Size,t:LastModified}' --output json)"
latest="$(jq -c '[.[]? | select(.k | test("/misskey\\.dump\\.age$"))] | sort_by(.t) | last // empty' <<< "$objects")"
[ -n "$latest" ] || fail "R2 にダンプが1つもありません"

key="$(jq -r .k <<< "$latest")"
size="$(jq -r .s <<< "$latest")"
t="$(jq -r .t <<< "$latest")"
age_h=$(( ( $(date +%s) - $(date -d "$t" +%s) ) / 3600 ))

summary "## 最新のバックアップ" "" "| 項目 | 値 |" "|---|---|" \
	"| キー | \`${key}\` |" "| 大きさ | ${size} bytes |" "| 日時 | ${t}(${age_h} 時間前) |" ""

[ "$age_h" -lt "$MAX_AGE_HOURS" ] || fail "最新のダンプが ${age_h} 時間前のものです(上限 ${MAX_AGE_HOURS} 時間)"
[ "$size" -ge "$MIN_DUMP_BYTES" ] || fail "最新のダンプが小さすぎます(${size} bytes)"
echo "ok: ${key} (${size} bytes, ${age_h}h ago)"
