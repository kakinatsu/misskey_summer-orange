# 本番の日次バックアップ(summer-orange 独自)

本番の DB と設定ファイルを毎日バックアップし、サーバー上と R2 のバックアップ用バケットの2か所に置く。方針と経緯は Issue #6 を参照。

## 全体の形

| 置き場(リポジトリ) | 本番での置き場 | 役割 |
|---|---|---|
| `backup.sh` | `/opt/misskey/backup.sh` | ダンプと設定を固め、R2 へ送る |
| `misskey-backup.service` / `.timer` | `/etc/systemd/system/` | 毎日 4:30 JST に `backup.sh` を動かす |
| `check-latest.sh` | (GitHub Actions) | R2 の最新バックアップが新しいかを判定する |
| `.github/workflows/so-backup-check.yml` | (GitHub) | 毎朝 9:00 JST に `check-latest.sh` を動かし、だめなら知らせる |
| `.github/workflows/so-deploy.yml` | (GitHub) | 本番への反映前に `check-latest.sh` を動かし、だめなら止まる |
| `fetch-latest.sh` | テスト環境 | R2 から最新を取り、復号して壊れていないかを確かめる |

- サーバー上: `/var/backups/misskey/daily/<日時>/` に直近7日分。中身は `misskey.dump`(`pg_dump -Fc`)、`config.tar.gz`、`SHA256SUMS`。
- R2: バックアップ用バケットの `daily/<日時>/` に、`age` で暗号化したもの(`misskey.dump.age`、`config.tar.gz.age`)と `SHA256SUMS`。30日のバケットロックと、31日で消すライフサイクルルールを付ける。
- デプロイ時のダンプ(`deploy.sh` が `/var/backups/misskey/` 直下に作るもの)とは別に管理する。
- メディアはすでに R2 にあるので含めない。Redis(ジョブキュー・キャッシュ)も含めない。

### R2 へ送る前に暗号化する理由

ダンプには、このサーバーのユーザーの情報だけでなく、連合先から届いた投稿も入っている。R2 のキーが漏れただけで、連合先の投稿まで読まれる状態は避ける。R2 自体も保存時に暗号化するが、キーを持つ人には中身が読めてしまう。

サーバーには `age` の公開鍵だけを置く。サーバーが乗っ取られても、R2 にある過去のバックアップは読まれない。

その代わり、**秘密鍵を失うと、R2 のバックアップは全部読めなくなる。** 秘密鍵は作業用 PC とパスワードマネージャーの2か所に置く。定期の復元確認で、両方に鍵があることも確かめる。

### 失敗を見落としても困りにくくする仕組み

「必ずここを見る」と約束できる場所は無い。なので、知らせを見落としても困りにくい作りにする。

1. **毎朝の確認と知らせ**: `so: Backup check` が毎朝 R2 を見て、26時間以内に 50MB 以上のダンプが無ければ失敗する。失敗すると、GitHub の通知に加えて、本番の Misskey で管理者へダイレクト投稿を送る。直るまで毎日送るので、1回見落としても次がある。
2. **本番への反映を止める**: `so: Deploy to production` は、反映の前に同じ確認をする。バックアップが古ければ止まる。知らせを全部見落としても、次のリリースで必ず気づく。
3. **復元確認はリリースの手順に組み込む**: リリース前のテスト環境での確認では、`fetch-latest.sh` で取った R2 の最新バックアップを復元して使う。リリースするたびに「R2 から戻せる」ことも確かめられる(下の「復元確認」)。

外から確かめるので、スクリプトの失敗、タイマーの停止、R2 へ送れない場合のどれでも気づける。VPS ごと止まった場合は Misskey への知らせは届かないが、そのときは Misskey 自体が開けないので異常に気づける。

#### 緊急時に反映の関門を通す

緊急の修正や前の版への戻しで、バックアップが古くても反映したいときがある。そのときだけ、`so: Deploy to production` の `skip_backup_check_reason` に理由を書いて実行する。空のままなら必ず確認する。理由と実行者は、その実行のサマリーに残る。

この場合も、`deploy.sh` が反映の直前にサーバー上へダンプを取る。ただしサーバーの外には残らない。

#### 注意

- public リポジトリでは、60日間リポジトリに動きが無いと定期実行が自動で無効になる。無効になったら Actions 画面から有効に戻す。
- サーバー上の実行ログは `journalctl -u misskey-backup` で見る。
- 関門と毎朝の確認は、リポジトリ変数 `BACKUP_CHECK_ENABLED` が `true` のときだけ動く。バックアップが動き出す前に反映が止まらないようにするため。

## 初回準備

### Cloudflare(R2)

1. バックアップ用のバケットを作る(メディア用とは別。公開しない)。
2. バケットロックを付ける。全オブジェクトを30日保持する。
3. ライフサイクルルールを付ける。31日経ったオブジェクトを削除する。
4. R2 の API トークンを2つ作る。どちらもバックアップ用バケットだけに絞る。
   - サーバー用: Object Read & Write
   - 確認ワークフロー用: Object Read only

R2 のトークンには「書けるが消せない」権限が無い。バケットロックは、サーバー用トークンが漏れても直近30日分を消されないようにするためのもの。

### 本番サーバー(root)

0. 作業用 PC で `age` の鍵ペアを作る(`age-keygen -pq -o misskey-backup.key`。耐量子の形式にする)。出力の `Public key: age1...` を控える。秘密鍵ファイルはパスワードマネージャーにも保存し、サーバーには置かない。
1. `rclone` と `age` を入れる。どちらも apt ではなく公式の配布物を使う。
   - rclone: R2 に対応した版が要るため。
   - age: v1.3.0 以上が要る。鍵は耐量子の形式(公開鍵が `age1pq1...`)で、Ubuntu 22.04 の apt 版(v1.0)や v1.2 では暗号化できない(v1.2.1 は `age-plugin-pq` が無いというエラーで止まる)。GitHub の FiloSottile/age のリリースから `age-<版>-linux-amd64.tar.gz` を取り、`age` と `age-keygen` を `/usr/local/bin/` に置く。テスト環境(復号する側)も同じく v1.3.0 以上にする。
2. スクリプトとユニットを置く。

   ```sh
   install -o root -g root -m 755 backup.sh /opt/misskey/backup.sh
   install -o root -g root -m 644 misskey-backup.service misskey-backup.timer /etc/systemd/system/
   systemctl daemon-reload
   ```

3. 設定ファイル `/etc/misskey-backup.env`(root:root 600)を作る。rclone の接続先もここに環境変数で書く。

   ```sh
   RCLONE_DEST=r2backup:<バケット名>
   RCLONE_CONFIG_R2BACKUP_TYPE=s3
   RCLONE_CONFIG_R2BACKUP_PROVIDER=Cloudflare
   RCLONE_CONFIG_R2BACKUP_ENDPOINT=https://<アカウントID>.r2.cloudflarestorage.com
   RCLONE_CONFIG_R2BACKUP_ACCESS_KEY_ID=<サーバー用トークンの Access Key ID>
   RCLONE_CONFIG_R2BACKUP_SECRET_ACCESS_KEY=<サーバー用トークンの Secret Access Key>
   # age の公開鍵(age1...)。必須
   AGE_RECIPIENT=<公開鍵>
   ```

4. 1回だけ手で動かし、R2 に届いたことを確かめる。

   ```sh
   systemctl start misskey-backup.service
   journalctl -u misskey-backup -n 50 --no-pager
   ```

5. R2 から取ったバックアップをテスト環境へ復元し、起動できることを確かめる(下の「戻すとき」)。
6. タイマーを有効にする。

   ```sh
   systemctl enable --now misskey-backup.timer
   systemctl list-timers misskey-backup.timer
   ```

### GitHub

Settings → Secrets and variables → Actions に登録する。

| 種類 | 名前 | 中身 |
|---|---|---|
| Secret | `R2_BACKUP_ENDPOINT` | `https://<アカウントID>.r2.cloudflarestorage.com` |
| Secret | `R2_BACKUP_BUCKET` | バックアップ用バケット名 |
| Secret | `R2_BACKUP_READ_ACCESS_KEY_ID` | 確認用トークンの Access Key ID |
| Secret | `R2_BACKUP_READ_SECRET_ACCESS_KEY` | 確認用トークンの Secret Access Key |
| Secret | `MISSKEY_ALERT_TOKEN` | 知らせを送る Misskey アカウントのアクセストークン(権限は「ノートを作成・削除する」だけ) |
| Secret | `MISSKEY_ALERT_TO_USER_ID` | 知らせを受け取る管理者アカウントのユーザー ID |
| Variable | `BACKUP_CHECK_ENABLED` | `true`(R2 に最初のバックアップが届いてから登録する。登録前は毎朝の確認も反映前の関門も動かない) |

知らせ用の Misskey アカウントは、管理者とは別のアカウント(例: バックアップ通知用のボット)にする。自分から自分へのダイレクト投稿では、通知が出ないおそれがあるため。

登録したら、Actions 画面から `so: Backup check` を手で1回実行し、成功することを確かめる。知らせが届くかは、`R2_BACKUP_BUCKET` を一時的に存在しない名前にして実行すると確かめられる。

## 戻すとき

1. R2 の `daily/<日時>/` から3つのファイルを取り、秘密鍵で復号する。

   ```sh
   age -d -i misskey-backup.key -o misskey.dump misskey.dump.age
   age -d -i misskey-backup.key -o config.tar.gz config.tar.gz.age
   ```

2. `sha256sum -c SHA256SUMS` で壊れていないことを確かめる。
3. Misskey を止め、`pg_restore` で DB に戻す。

   ```sh
   cd /opt/misskey && docker compose stop web
   sudo -u postgres dropdb misskey
   sudo -u postgres createdb -O <DBユーザー> misskey
   sudo -u postgres pg_restore -d misskey --no-owner --role=<DBユーザー> misskey.dump
   docker compose up -d web
   ```

サーバー上に残っている直近7日分(暗号化前)を使うときは、1 と 2 は要らない。

## 復元確認(リリースのたび)

リリース前にテスト環境で新しい版を確かめるとき、本番 DB の代わりに R2 の最新バックアップを使う。

```sh
# テスト環境で。読み取り専用トークンを rclone の環境変数に入れておく(fetch-latest.sh の先頭を参照)
so/backup/fetch-latest.sh <age の秘密鍵ファイル> <出力先>
```

`sha256sum -c` まで通ったら、出力先の `misskey.dump` をテスト環境の手順どおりに復元する。起動前に本番の秘密(R2・Turnstile・SMTP)を消し、連合を止める。

これで、R2 から取れること・秘密鍵で戻せること・ダンプが壊れていないこと・その版で起動することを、リリースのたびにまとめて確かめられる。

リリースが長く空くと、復元確認も空く。気になる場合は、リリースが無くても同じ手順を流す。

## backup.sh を変えるとき

本番の `/opt/misskey/backup.sh` は自動では更新されない。このリポジトリの `so/backup/backup.sh` を変えたら、マージ後に本番へ手で入れ替える。

## Docker 化の段階2で変わること

PostgreSQL もコンテナに移ると、ホストの `sudo -u postgres pg_dump` が使えなくなる。`backup.sh` の `db_dump` 関数だけを、`docker compose exec -T db pg_dump ...` に差し替える。`deploy.sh` のダンプ部分も同じく見直す。
