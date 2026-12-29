# かきなつのなつみかん

知り合い向けの Misskey サーバー [misskey.kknt.net](https://misskey.kknt.net/) で動かしている、Misskey のフォークです。本家の安定版に追従しながら、独自の変更を加えています。

## 本家との差分

本家 [misskey-dev/misskey](https://github.com/misskey-dev/misskey) の 2026.12.0 に、次の変更を加えています。

**機能**

| 内容 | 主なファイル |
|---|---|
| ノートに⭐リアクションの1タップボタンを追加。設定で非表示にできる | `packages/frontend/src/components/MkNote.vue`, `MkNoteDetailed.vue`, `packages/frontend/src/composables/use-note.ts` |
| ノート下のボタンを、数字の有無によらず等間隔に並べる。両端は本文の幅にそろえる | `packages/frontend/src/components/MkNote.vue`, `MkNoteDetailed.vue` |
| リアクションの取り消し時に、常に確認を出す | `packages/frontend/src/composables/use-note.ts` |
| 不正・空のリアクションのフォールバックを ❤ から ⭐ に変更 | `packages/backend/src/core/ReactionService.ts` |
| 「いいねのみ」のノートに付くリアクションと、「リモートはいいねのみ」のノートに連合先から届くリアクションを、❤ から ⭐ に変更。アイコンも星にする | `packages/backend/src/core/ReactionService.ts`, `packages/frontend/src/composables/use-note.ts`, `packages/frontend/src/components/MkNote.vue`, `MkNoteDetailed.vue`, `MkNotification.vue`, `MkPostForm.vue`, `packages/frontend-embed/src/components/EmNote.vue`, `EmNoteDetailed.vue` |
| Mastodon などの連合先で編集された投稿を反映する。「編集済み」と日時を出し、編集前の投稿も読める。リノート・引用した人には通知する | `packages/backend/src/core/activitypub/models/ApNoteUpdateService.ts`, `packages/backend/src/models/RemoteNoteRevision.ts`, `packages/backend/src/server/api/endpoints/notes/remote-revisions.ts`, `packages/frontend/src/components/MkNoteEditedMark.vue`, `MkNoteRevisionsDialog.vue` |

取り消しに確認を付けているのは、取り消しと付け直しが連合先のサーバーにも届くためです。

**運用**

| 内容 | 主なファイル |
|---|---|
| 版番号に `+so.N` を付与 | `package.json`, `packages/misskey-js/package.json` |
| Node.js を本家より新しい版に更新 | `Dockerfile`, `.node-version` |
| コンテナイメージの公開と、本番への反映 | `.github/workflows/so-*.yml`, `so/deploy/` |
| Issue テンプレートをこのフォーク向けに変更 | `.github/ISSUE_TEMPLATE/` |

## 文書

- [CHANGELOG-so.md](CHANGELOG-so.md): このフォークの変更履歴
- [so/VERSIONING.md](so/VERSIONING.md): 版番号の付け方と、本家の新しい版を取り込む手順
- [so/deploy/README.md](so/deploy/README.md): 本番に反映する手順と、前の版に戻す手順

## 版番号とタグ

`<本家の版>+so.<連番>`(例: `2026.12.0+so.2`)。`+` 以降は semver のビルドメタデータなので、本家の同じ版と同等に扱われます。連番は本家の版ごとに1から数え直します。

タグを push すると、コンテナイメージ `ghcr.io/kakinatsu/misskey-so` が自動で公開されます。本番に反映されるのは、その後に GitHub Actions の `so: Deploy to production` を手で実行したときだけです。

---

<div align="center">
<a href="https://misskey-hub.net">
	<img src="./assets/title_float.svg" alt="Misskey logo" style="border-radius:50%" width="300"/>
</a>

**🌎 **Misskey** is an open source, federated social media platform that's free forever! 🚀**

[Learn more](https://misskey-hub.net/)

---

<a href="https://misskey-hub.net/servers/">
		<img src="https://custom-icon-badges.herokuapp.com/badge/find_an-instance-acea31?logoColor=acea31&style=for-the-badge&logo=misskey&labelColor=363B40" alt="find an instance"/></a>

<a href="https://misskey-hub.net/docs/for-admin/install/guides/">
		<img src="https://custom-icon-badges.herokuapp.com/badge/create_an-instance-FBD53C?logoColor=FBD53C&style=for-the-badge&logo=server&labelColor=363B40" alt="create an instance"/></a>

<a href="./CONTRIBUTING.md">
		<img src="https://custom-icon-badges.herokuapp.com/badge/become_a-contributor-A371F7?logoColor=A371F7&style=for-the-badge&logo=git-merge&labelColor=363B40" alt="become a contributor"/></a>

<a href="https://discord.gg/Wp8gVStHW3">
		<img src="https://custom-icon-badges.herokuapp.com/badge/join_the-community-5865F2?logoColor=5865F2&style=for-the-badge&logo=discord&labelColor=363B40" alt="join the community"/></a>

<a href="https://www.patreon.com/syuilo">
		<img src="https://custom-icon-badges.herokuapp.com/badge/become_a-patron-F96854?logoColor=F96854&style=for-the-badge&logo=patreon&labelColor=363B40" alt="become a patron"/></a>

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/misskey-dev/misskey)

<a href="https://flatt.tech/oss/gmo/trampoline" target="_blank"><img src="https://flatt.tech/assets/images/badges/gmo-oss.svg" height="24px"/></a>

</div>

## Thanks

<a href="https://sentry.io/"><img src="https://github.com/misskey-dev/misskey/assets/4439005/98576556-222f-467a-94be-e98dbda1d852" height="30" alt="Sentry" /></a>

Thanks to [Sentry](https://sentry.io/) for providing the error tracking platform that helps us catch unexpected errors.

<a href="https://www.chromatic.com/"><img src="https://user-images.githubusercontent.com/321738/84662277-e3db4f80-af1b-11ea-88f5-91d67a5e59f6.png" height="30" alt="Chromatic" /></a>

Thanks to [Chromatic](https://www.chromatic.com/) for providing the visual testing platform that helps us review UI changes and catch visual regressions.

<a href="https://about.codecov.io/for/open-source/"><img src="https://about.codecov.io/wp-content/themes/codecov/assets/brand/sentry-cobranding/logos/codecov-by-sentry-logo.svg" height="30" alt="Codecov" /></a>

Thanks to [Codecov](https://about.codecov.io/for/open-source/) for providing the code coverage platform that helps us improve our test coverage.

<a href="https://crowdin.com/"><img src="https://user-images.githubusercontent.com/20679825/230709597-1299a011-171a-4294-a91e-355a9b37c672.svg" height="30" alt="Crowdin" /></a>

Thanks to [Crowdin](https://crowdin.com/) for providing the localization platform that helps us translate Misskey into many languages.

<a href="https://hub.docker.com/"><img src="https://user-images.githubusercontent.com/20679825/230148221-f8e73a32-a49b-47c3-9029-9a15c3824f92.png" height="30" alt="Docker" /></a>

Thanks to [Docker](https://hub.docker.com/) for providing the container platform that helps us run Misskey in production.

---

<div align="center">
	
Support us with a ⭐ !

[![Star History Chart](https://api.star-history.com/svg?repos=misskey-dev/misskey&type=Date)](https://star-history.com/#misskey-dev/misskey&Date)

</div>
