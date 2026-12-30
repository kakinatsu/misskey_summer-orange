#!/bin/bash
# summer-orange 独自: 本家との差分の検査(so: Upstream check)が止まっていないかを確かめる
# 使う場所: so: Deploy to production(反映前の関門)
#
# 見るのは「検査が最後まで動いたか」だけで、本家とぶつかったかどうかは問わない
# (ぶつかっていても、今の main を本番に反映することに害はないため)。
#
# 必要な環境変数: GH_TOKEN(actions: read)、GITHUB_REPOSITORY
# 任意: MAX_AGE_DAYS(既定 14)
set -euo pipefail

: "${GH_TOKEN:?}" "${GITHUB_REPOSITORY:?}"
: "${MAX_AGE_DAYS:=14}"

fail() {
	echo "::error::$1"
	echo "Actions の「so: Upstream check」を手で実行し、成功してからやり直してください。無効になっていたら有効に戻します。"
	exit 1
}

runs="$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/so-upstream-check.yml/runs?branch=main&status=success&per_page=50")" \
	|| fail "本家との差分の検査の記録を読めませんでした"
last="$(jq -r '[.workflow_runs[] | select(.event != "pull_request") | .created_at] | max // empty' <<< "$runs")"
[ -n "$last" ] || fail "本家との差分の検査が、まだ一度も成功していません"

age_days=$(( ( $(date +%s) - $(date -d "$last" +%s) ) / 86400 ))
[ "$age_days" -lt "$MAX_AGE_DAYS" ] || fail "本家との差分の検査が ${age_days} 日間成功していません(上限 ${MAX_AGE_DAYS} 日)"
echo "ok: 最後の成功は ${last}(${age_days} 日前)"
