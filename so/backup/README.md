# 本番の日次バックアップ(summer-orange 独自)

本番の DB と設定ファイルを毎日バックアップし、サーバー上と R2 のバックアップ用バケットの2か所に置く。方針と経緯は Issue #6 を参照。

## 全体の形

| 置き場(リポジトリ) | 本番での置き場 | 役割 |
|---|---|---|
| `backup.sh` | `/opt/misskey/backup.sh` | ダンプと設定を固め、R2 へ送る |
| `misskey-backup.service` / `.timer` | `/etc/systemd/system/` | 毎日 4:30 JST に `backup.sh` を動かす |
| `.github/workflows/so-backup-check.yml` | (GitHub) | 毎朝 9:00 JST に R2 を見て、新しいバックアップが無ければ失敗する |

- サーバー上: `/var/backups/misskey/daily/<日時>/` に直近7日分。中身は `misskey.dump`(`pg_dump -Fc`)、`config.tar.gz`、`SHA256SUMS`。
- R2: バックアップ用バケットの `daily/<日時>/` に、`age` で暗号化したもの(`misskey.dump.age`、`config.tar.gz.age`)と `SHA256SUMS`。30日のバケットロックと、31日で消すライフサイクルルールを付ける。
- デプロイ時のダンプ(`deploy.sh` が `/var/backups/misskey/` 直下に作るもの)とは別に管理する。
- メディアはすでに R2 にあるので含めない。Redis(ジョブキュー・キャッシュ)も含めない。

### R2 へ送る前に暗号化する理由

ダンプには、このサーバーのユーザーの情報だけでなく、連合先から届いた投稿も入っている。R2 のキーが漏れただけで、連合先の投稿まで読まれる状態は避ける。R2 自体も保存時に暗号化するが、キーを持つ人には中身が読めてしまう。

サーバーには `age` の公開鍵だけを置く。サーバーが乗っ取られても、R2 にある過去のバックアップは読まれない。

その代わり、**秘密鍵を失うと、R2 のバックアップは全部読めなくなる。** 秘密鍵は作業用 PC とパスワードマネージャーの2か所に置く。定期の復元確認で、両方に鍵があることも確かめる。

### 失敗に気づく仕組み

`backup.sh` 自身は通知しない。`so: Backup check` ワークフローが毎朝 R2 を見て、26時間以内に 50MB 以上のダンプが無ければ失敗する。失敗すると、この定期実行を最後に変更した人へ GitHub から通知が届く。ほかの通知先(チャット等)を足すときは、ワークフローの `Notify` ステップに書く。

外から確かめるので、スクリプトの失敗、タイマーの停止、VPS ごとの停止、R2 へ送れない場合のどれでも気づける。

- public リポジトリでは、60日間リポジトリに動きが無いと定期実行が自動で無効になる。無効になったら Actions 画面から有効に戻す。
- サーバー上の実行ログは `journalctl -u misskey-backup` で見る。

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

0. 作業用 PC で `age` の鍵ペアを作る(`age-keygen -o misskey-backup.key`)。出力の `Public key: age1...` を控える。秘密鍵ファイルはパスワードマネージャーにも保存し、サーバーには置かない。
1. `rclone` と `age` を入れる。rclone は R2 に対応した版が要るので、apt ではなく公式の配布物を使う。age は `apt install age` でよい。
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
| Variable | `BACKUP_CHECK_ENABLED` | `true`(準備が終わるまでは登録しない。登録前はワークフローが動かない) |

登録したら、Actions 画面から `so: Backup check` を手で1回実行し、成功することを確かめる。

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

## 定期の復元確認

3か月に1回、R2 から取ったバックアップをテスト環境へ戻し、起動まで確かめる。知らせ方は未定(Issue #6 で決める)。

確かめること:

- R2 から最新の `daily/<日時>/` を取得できる
- 秘密鍵で復号でき、`sha256sum -c SHA256SUMS` が通る
- テスト環境へ `pg_restore` し、エラーなく終わる
- テスト環境の Misskey が起動し、最新の投稿が見える
- 秘密鍵の保管先(PC とパスワードマネージャー)の両方に鍵がある

注意点:


- テスト環境では、起動前に本番の秘密(R2・Turnstile・SMTP)を消し、連合を止める(テスト環境の手順に従う)。
- 確かめた日時・使ったバックアップ・気づいたことを Issue #6 か、その時の記録先に残す。

## backup.sh を変えるとき

本番の `/opt/misskey/backup.sh` は自動では更新されない。このリポジトリの `so/backup/backup.sh` を変えたら、マージ後に本番へ手で入れ替える。

## Docker 化の段階2で変わること

PostgreSQL もコンテナに移ると、ホストの `sudo -u postgres pg_dump` が使えなくなる。`backup.sh` の `db_dump` 関数だけを、`docker compose exec -T db pg_dump ...` に差し替える。`deploy.sh` のダンプ部分も同じく見直す。
