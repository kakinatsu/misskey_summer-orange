# 本番デプロイ(summer-orange 独自)

テスト環境で確認したタグを指定して、GitHub Actions の `so: Deploy to production` を手で実行すると、本番のイメージが差し替わります。

## 流れ

1. main にマージし、タグ `<版>+so.<N>` を付けて push する。
2. `so: Docker image (GHCR)` が `ghcr.io/kakinatsu/misskey-so:<版>-so.<N>` をビルド・公開する。
3. そのイメージをテスト環境で起動して確認する。
4. Actions 画面の `so: Deploy to production` で「Run workflow」を押し、ブランチ `main`・タグ名を指定して実行する。
5. `resolve` ジョブがタグからイメージの digest を確定し、サマリーに表示する。
   あわせて、R2 の日次バックアップが新しいかを確かめ、古ければ止まる。緊急の修正・戻しでどうしても通したいときだけ、`skip_backup_check_reason` に理由を書いて実行する([backup/README.md](../backup/README.md))。
6. `deploy` ジョブが本番の `deploy` ユーザーへ SSH し、`/opt/misskey/deploy.sh` が次を行う。
   - DB を `/var/backups/misskey/` にバックアップ(直近7本を保持)
   - `/opt/misskey/.env` の `MISSKEY_IMAGE` を差し替えて `docker compose up -d web`
   - `/api/meta` の `version` がタグと一致するまで最大300秒待つ
   - 一致しなければ前のイメージに戻す(**DB は戻さない**。必要ならバックアップから手で戻す)
   - ただし、その間に DB マイグレーションが適用されていたら自動では戻さずに止まる(旧イメージが新しいスキーマで動くのを避けるため)。この場合は README 末尾の手順で DB ごと戻す

前の版に戻したいときも、同じワークフローを前のタグで実行する(DB マイグレーションを含む版をまたぐときは、末尾の手順で DB も戻す)。

## 本番サーバーの準備(初回のみ)

root で行う。

1. compose がイメージを `.env` から読むようにする。

   ```yaml
   # /opt/misskey/compose.yml の services.web
   image: ${MISSKEY_IMAGE}
   ```

   `.env` は必須。無いとスクリプトは途中で止まる。

   ```sh
   # /opt/misskey/.env (root:root 644)
   MISSKEY_IMAGE=ghcr.io/kakinatsu/misskey-so@sha256:<現在の digest>
   ```

2. スクリプトを置く。

   ```sh
   install -o root -g root -m 755 deploy.sh /opt/misskey/deploy.sh
   ```

3. 専用ユーザーを作り、スクリプトだけを sudo で実行できるようにする。

   ```sh
   useradd --create-home --shell /bin/bash deploy
   passwd -l deploy
   echo 'deploy ALL=(root) NOPASSWD: /opt/misskey/deploy.sh' > /etc/sudoers.d/misskey-deploy
   chmod 440 /etc/sudoers.d/misskey-deploy
   visudo -cf /etc/sudoers.d/misskey-deploy
   ```

   `deploy` ユーザーは docker グループに入れない(docker グループは root 相当のため)。

4. デプロイ専用の鍵ペアを**管理者の PC で**作り、公開鍵だけをサーバーに強制コマンド付きで登録する。秘密鍵はサーバーにもリポジトリにも置かない。

   ```sh
   # PC(PowerShell など)で
   ssh-keygen -t ed25519 -N "" -C github-actions-deploy -f deploy_key
   ```

   ```sh
   # サーバーで(root)。<公開鍵> は PC の deploy_key.pub の1行
   install -d -o deploy -g deploy -m 700 /home/deploy/.ssh
   echo 'command="/opt/misskey/deploy.sh",restrict <公開鍵>' > /home/deploy/.ssh/authorized_keys
   chown deploy:deploy /home/deploy/.ssh/authorized_keys
   chmod 600 /home/deploy/.ssh/authorized_keys
   ```

## GitHub の準備(初回のみ)

Settings → Environments で `production` を作る。

- Deployment branches and tags: 「Selected branches and tags」でブランチ `main` だけを許可する(main 以外のブランチから実行すると deploy ジョブが拒否される。タグの形式はワークフロー側で検証している)
- Required reviewers は設定しない(実行すること自体がデプロイの判断なので、二重の確認はしない)
- Environment secrets:

| 名前 | 中身 |
|---|---|
| `DEPLOY_HOST` | 本番の IP アドレスまたはホスト名 |
| `DEPLOY_SSH_KEY` | PC で作った秘密鍵 `deploy_key` の中身。**管理者本人が登録する**(例: `gh secret set DEPLOY_SSH_KEY --env production --repo kakinatsu/misskey_summer-orange < deploy_key`、または画面で貼り付け)。登録後、PC の `deploy_key` は削除する |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <ホスト>` の出力。取得後、サーバー上の `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` と指紋が一致することを確認する |

## deploy.sh を変えるとき

本番の `/opt/misskey/deploy.sh` は自動では更新されない。このリポジトリの `so/deploy/deploy.sh` を変えたら、マージ後に本番へ手で入れ替える(手順は「本番サーバーの準備」の 2)。

## 手で戻すとき

```sh
cd /opt/misskey
cp -p .env.prev .env
docker compose up -d web
```

DB も戻す必要があるときは、Misskey を止めてから `/var/backups/misskey/` のダンプを `pg_restore` で戻す。
