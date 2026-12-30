#!/bin/bash
# summer-orange 独自: 本家の版を、作業ツリー上で試しに取り込む(push はしない)
#
# 使い方:
#   try-merge.sh latest       本家の最新の正式版のタグを表示する(-alpha / -beta / -rc は除く)
#   try-merge.sh merge <タグ>  今の HEAD に <タグ> を取り込む。使い捨ての作業ツリーで実行する
#
# merge の終了コード: 0=取り込めた / 10=取り込み済み / 20=衝突した / それ以外=検査そのものの失敗
# 衝突したファイルは、標準出力に1行ずつ書く。
#
# 版番号の行と Node.js の版は、毎回必ず食い違うが決め方が決まっているので、衝突として扱わない。
#   - 版番号(package.json 2か所): <本家の版>+so.1 にする
#   - Node.js(.node-version と Dockerfile): 本家とこのフォークの新しい方にする
set -euo pipefail

UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/misskey-dev/misskey.git}"
VERSION_FILES=(package.json packages/misskey-js/package.json)
UPSTREAM_REF=refs/so-upstream/target

log() { echo "$*" >&2; }

latest() {
	local tags tag
	tags="$(git ls-remote --tags --refs "$UPSTREAM_URL")"
	tag="$(sed 's#.*refs/tags/##' <<< "$tags" | { grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' || true; } | sort -V | tail -n 1)"
	[ -n "$tag" ] || { log "本家の正式版のタグが見つかりません"; exit 1; }
	echo "$tag"
}

set_version() { # <版>
	local f
	for f in "${VERSION_FILES[@]}"; do
		sed -i -E "0,/^(\s*\"version\": \")[^\"]*(\")/s//\1$1\2/" "$f"
	done
}

node_of() { git show "$1:.node-version" | tr -d '[:space:]'; }

set_node() { # <版>
	echo "$1" > .node-version
	sed -i -E "s/^(ARG NODE_VERSION=)[0-9.]+/\1$1/" Dockerfile
}

merge() {
	local tag="$1" base base_version our_node their_node node conflicts
	[[ "$tag" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { log "タグの形式が不正です: $tag"; exit 1; }
	[ -z "$(git status --porcelain --untracked-files=no)" ] || { log "コミットしていない変更があります"; exit 1; }
	[ "$(git rev-parse --is-shallow-repository)" = false ] || { log "履歴が途中までしかありません(fetch-depth: 0 が必要)"; exit 1; }

	git fetch --quiet --no-tags "$UPSTREAM_URL" "+refs/tags/$tag:$UPSTREAM_REF"
	if git merge-base --is-ancestor "$UPSTREAM_REF" HEAD; then
		log "$tag は取り込み済みです"
		exit 10
	fi

	base="$(git merge-base HEAD "$UPSTREAM_REF")"
	base_version="$(git show "$base:package.json" | jq -r .version)"
	our_node="$(node_of HEAD)"
	their_node="$(node_of "$UPSTREAM_REF")"

	# 決め方が決まっている行を先に分岐元の値へ戻しておくと、本家の値がそのまま入り、
	# 同じファイルのほかの行の衝突は見落とさない
	set_version "$base_version"
	set_node "$(node_of "$base")"
	git config user.name >/dev/null || export GIT_AUTHOR_NAME=so-upstream-check GIT_COMMITTER_NAME=so-upstream-check
	git config user.email >/dev/null || export GIT_AUTHOR_EMAIL=noreply@github.com GIT_COMMITTER_EMAIL=noreply@github.com
	git -c commit.gpgsign=false commit --quiet --allow-empty -am "chore: 試し取り込みの準備"

	if ! git -c commit.gpgsign=false merge --quiet --no-edit --no-ff "$UPSTREAM_REF" >&2; then
		conflicts="$(git diff --name-only --diff-filter=U)"
		[ -n "$conflicts" ] || { log "衝突以外の理由で取り込めませんでした"; exit 1; }
		echo "$conflicts"
		exit 20
	fi

	node="$(printf '%s\n%s\n' "$our_node" "$their_node" | sort -V | tail -n 1)"
	set_version "$tag+so.1"
	set_node "$node"
	log "$tag を取り込めました(Node.js $node)"
}

case "${1:-}" in
	latest) latest ;;
	merge) merge "${2:?タグを指定してください}" ;;
	*) log "使い方: $0 latest | merge <タグ>"; exit 2 ;;
esac
