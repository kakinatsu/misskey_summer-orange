#!/bin/bash
# summer-orange 独自: 試しに取り込んだ作業ツリーで、テストを1種類実行する
# 使い方: suite.sh <種類>。種類は下の case を参照
# 内容は本家の test-*.yml / lint.yml に合わせている。本家が変えたら、ここも合わせる
#
# たまたまの失敗(通信、不安定なテスト)を「ぶつかった」と数えないよう、失敗したら1回だけやり直す。
set -euo pipefail

suite="${1:?種類を指定してください}"

twice() {
	"$@" && return 0
	echo "::warning::失敗したので、もう一度だけ試します: $*"
	sleep 10
	"$@"
}

# 失敗したテストが残したデータを、やり直しに持ち越さない
reset_db() {
	psql -q -h 127.0.0.1 -p 54312 -U postgres \
		-c 'DROP DATABASE IF EXISTS "test-misskey" WITH (FORCE)' -c 'CREATE DATABASE "test-misskey"'
	exec 3<>/dev/tcp/127.0.0.1/56312
	printf 'FLUSHALL\r\n' >&3
	read -r -t 10 _ <&3
	exec 3>&-
}

backend_unit() { reset_db && pnpm --filter backend test --run; }
backend_e2e() { reset_db && pnpm --filter backend test:e2e --run; }
migration() {
	reset_db \
		&& MISSKEY_CONFIG_YML=test.yml pnpm --filter backend migrate \
		&& MISSKEY_CONFIG_YML=test.yml pnpm --filter backend check-migrations
}
frontend_e2e() {
	reset_db && pnpm start-server-and-test start:test http://localhost:61812 "pnpm --filter frontend test:e2e"
}
federation() (
	cd packages/backend/test-federation
	docker compose down --volumes || true
	docker compose up -d --scale tester=0 && docker compose run --no-deps tester && return 0
	docker compose logs | tail -n 300
	return 1
)

twice pnpm i --frozen-lockfile
cp .github/misskey/test.yml .config/test.yml
pnpm build

case "$suite" in
	typecheck)
		for w in backend frontend sw misskey-js; do pnpm --filter "$w" run typecheck; done
		;;
	backend-unit) twice backend_unit ;;
	backend-e2e) twice backend_e2e ;;
	migration) twice migration ;;
	frontend-unit) twice pnpm --filter frontend test ;;
	frontend-e2e)
		(cd packages/frontend && twice pnpm exec playwright install --with-deps chromium)
		twice frontend_e2e
		;;
	federation)
		NODE_VERSION="$(cat .node-version)"
		export NODE_VERSION
		(cd packages/backend/test-federation && bash ./setup.sh && sudo chmod 644 ./certificates/*.test.key)
		twice federation
		;;
	*) echo "知らない種類です: $suite" >&2; exit 2 ;;
esac
