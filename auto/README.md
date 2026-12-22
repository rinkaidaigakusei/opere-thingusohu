# 自動実行（課題1〜5：追加課題以外）

手順書の課題を、PC から EC2 に SSH でつないで自動で実行します。
今は **課題1〜5（LAMP・ユーザーディレクトリ・Basic認証・WordPress・Jupyter）** に対応（追加課題はまだ）。どれを実行するかは、ツールの「🤖 自動実行に渡す」欄のチェックボックスで選べます（終わっている手順は自動で飛ばします）。

> ⚠️ テスト中に使ってよいかは、担当の先生のルールに従ってください。授業の課題・練習用として作っています。

## いちばん簡単：CloudShell で全部（PC に何も入れない・AI も要らない）

1. ツールで問題文を入れて手順書を開き、上の **「🤖 自動実行に渡す」** 欄で、やる課題にチェックを入れて値を埋める（ssh の行は空のままでOK）
2. **「☁ CloudShell 用の一括コマンドをコピー」** を押す
3. AWS の **CloudShell** を開いて、貼り付けて Enter

これだけで、①問題文の値でインスタンスを作る（同じ名前のものが動いていればそれを使う）→ ②このリポジトリから自動実行のプログラムを取ってくる →
③チェックした課題を実行する → ④提出用のリンクを表示する、まで進みます。Python・paramiko・.pem のダウンロードは要りません（全部 CloudShell の中で済みます）。

- 途中で止まったら、原因を直して **同じコマンドをもう一度貼る** と、続きから進みます
- 設定（パスワード入り）は CloudShell の `~/ses` に保存されます。終わったら `rm -rf ~/ses ~/links.html` で消してください
- CloudShell は 20〜30 分くらい何も操作しないと切れることがあります。長い手順の間は、ときどき画面をクリックしてください
- リンク一覧ページ（パスワード入り）は CloudShell のホームに `links.html` としてコピーされます。「アクション」→「ファイルのダウンロード」で `links.html` と入れてダウンロードし、ダブルクリックで開きます（最後に枠で囲んで案内が出ます）。うまくいかないときは、最後に出る ssh の行をツールの「接続先」に貼り、「📄 リンク一覧をダウンロード」でも同じ一覧を取れます（docs/SPEC.md の 5.5）

## 使い方（自分の PC から実行する）

1. EC2 のインスタンスを起動し、AWS の「接続方法」に出る **ssh の行** と **.pem ファイル** を用意する
   （セキュリティグループで SSH(22) と HTTP(80) を許可しておく）
   - **起動も自動にするとき：** ツールの手順書の最初のステップ「【自動】CloudShell でインスタンスを起動」のコマンドをコピーして、CloudShell に1回貼る。
     最後に ssh の行が出ます。.pem は CloudShell の中にできるので、CloudShell の「アクション」→「ファイルのダウンロード」で
     `キーペア名.pem` を入れてダウンロードしてから、下の 2 に進む
2. どちらかの方法で起動する
   - **A. ツールでまとめて入れて渡す（おすすめ）：** ツールの手順書画面の上の **「🤖 自動実行に渡す」** 欄に、ssh の行と MySQL の root パスワードを入れて「自動実行に渡す（書き出す）」→
     `課題を自動実行.bat`（デスクトップの「課題1を自動実行」）をダブルクリック → 「この設定で実行しますか？」で Enter。
     書き出したファイル（ダウンロードの中のフォルダでもOK・1日以内のいちばん新しいもの）を自動で見つけるので、ほかは何も聞かれません
   - **B. その場で入力：** `課題を自動実行.bat` をダブルクリック → 「この設定で…」で n → ssh の行、.pem の場所、MySQL の root に設定するパスワードを入れる
3. 終わるまで待つ（5〜10分くらい）。最後に「🎉 すべて完了しました」と出ればOK

- 初回だけ、SSH 用の部品 `paramiko` を自動でインストールします（Python が必要）
- .pem は「ダウンロード」「デスクトップ」にあれば自動で見つけます。無ければ場所を聞かれます
- 実行しているコマンド（`$ …`）と、サーバの返事（`│ …`）が、ターミナルで手で打ったときと同じように **そのまま画面に流れます**。
  何千行も出るもの（phpMyAdmin の展開など）は、最初の60行と最後の5行だけ表示します。パスワードは ●●●● で隠します
- 途中で止まったら、原因を直してもう一度実行すると、**終わっている手順は飛ばして続きから** 進みます
- 記録は `logs/` に残ります（パスワードは ●●●● で伏せています）
- `ses-auto-config.json` にはパスワードが入っています。使い終わったら消してください

## 確認モード（何も実行しない）

```bash
python run.py --dry-run
```

実行するはずのコマンドを順番に表示するだけで、サーバには接続しません。

## やること（課題1）

| # | 手順 | 実行するコマンド（note より） |
|---|---|---|
| 1 | Apache | `sudo yum install -y httpd` |
| 2 | 起動・自動起動 | `sudo systemctl start httpd` / `sudo systemctl enable httpd` |
| 3 | python3-pip | `sudo yum install python3-pip -y` |
| 4 | wget | `sudo yum install -y wget` |
| 5 | 確認 | PC から `http://パブリックDNS/` を開いて「It works!」 |
| 6 | PHP | `sudo yum install -y php php-mbstring php-mysqlnd` / `sudo systemctl restart httpd` |
| 7 | MySQL のリポジトリ | `sudo rpm --import …` / `sudo dnf -y localinstall …` |
| 8 | MySQL | `sudo dnf -y install mysql mysql-community-client` / `sudo yum -y install mysql mysql-devel mysql-server` |
| 9 | 起動・自動起動 | `sudo systemctl start mysqld` / `sudo systemctl enable mysqld` |
| 10 | root パスワード | `sudo cat /var/log/mysqld.log \| grep root` で初期パスワードを読み取り → `set password for root@localhost = '…';` |
| 11 | phpMyAdmin | `cd /var/www/html&&sudo wget …&&sudo mkdir phpMyAdmin && sudo tar …&&sudo rm …` |
| 12 | 確認 | PC から `http://パブリックDNS/phpMyAdmin/` を開く |

## note との違い（自動で動かすため）

- `&&` でつながったコマンドは、1つずつ実行する（どこで失敗したか分かるように）。phpMyAdmin だけは note のまま1行で実行
- `sudo yum install wget` に `-y` を付ける（「Is this ok [y/N]」で止まらないように）
- `mysql -u root -p` で入って `set password …` を打つ代わりに、初期パスワードを自動で読み取り、同じ SQL 文を1回のコマンドで実行する
- `test.php` の作成（PHP導入確認）はしない（note でも「問題じゃなければやらなくてもいい」）
- 終わっている手順は飛ばす。phpMyAdmin が途中で失敗していた場合は、消してから入れ直す
- It works! と phpMyAdmin の表示を、PC から自動で確認する

## やること（課題2）

| # | 手順 | 実行するコマンド |
|---|---|---|
| 1 | 値の確認 | 「学籍番号」が残っていたら、ここで止まる |
| 2 | ユーザー作成 | `sudo useradd ユーザー` |
| 3 | パスワード | `echo 'ユーザー:パスワード' \| sudo chpasswd`（note の `sudo passwd` の代わり） |
| 4 | 確認 | `grep '^ユーザー:' /etc/passwd`（先生のブログの `cat /etc/passwd`） |
| 5 | userdir.conf | `sed` で 17行目をコメントアウト・24行目を `UserDir www`・31行目を `/home/*/www`（note では vi で手作業。元のファイルは `.bak`） |
| 6 | 再起動 | `sudo systemctl restart httpd.service` |
| 7 | 権限 | （ユーザーとして）`cd && cd ../ && chmod 755 ユーザー/` |
| 8 | 公開ディレクトリ | （ユーザーとして）`cd &&mkdir www` |
| 9 | index ファイル | （ユーザーとして）問題文の内容で書き込む（先生のブログの `vi index.php` の代わり） |
| 10 | 確認 | PC から `http://パブリックDNS/~ユーザー/` を開いて内容が出るか |

`su - ユーザー`（パスワード入力が要る）の代わりに、ec2-user から `sudo -u ユーザー` で実行しています。

## やること（課題3〜5）

**課題3：Basic認証**（先生のブログ）
`.htpasswd` を作る（`htpasswd -b` でパスワードを渡す）→ httpd.conf の最後に `<Directory "/home/*/www/フォルダ">` の設定を追記 →
secure.html（「Security Page : 学籍番号」）を作る → userdir.conf の Options の行から `Indexes` を消す（DirectoryIndex）→ 再起動 →
PC から「パスワードなしは 401」「ID・パスワードで開ける」「フォルダを開いてもファイル一覧が出ない」を確認

**課題4：WordPress**
データベースを `mysql` コマンドで作る（phpMyAdmin の代わり）→ 問題文の設置先で `wget …&&tar xzvf …`（**手順書の note は `cd /var/www` だが、自動実行では設置先で行う**）→
uploads を作って `chmod 777`（note どおり）→ WP-CLI でインストール（サイトのタイトル・ユーザー名・パスワード・メール、検索エンジンにインデックスさせない）→
画像つきの記事を公開して、**提出するURL** を表示

**課題5：Jupyter**
`pip install notebook`（note どおり）→ パスワードを設定ファイルに書き込む（`jupyter notebook password` の代わり）→
`jupyter notebook --ip='0.0.0.0'` を SSH を切っても止まらない形で起動 → hello.ipynb を作って Python を実行（`nbconvert`）→ PC から開けるか確認

**値について：** 問題文の「学籍番号」「学校の自分のメールアドレス」「9425XXX」が残っていると、その課題の最初で止まります。ツールの「自動実行に渡す」欄で直してから書き出してください。

## これから（全部の課題の自動化）

`ses_auto/tasks/` に課題ごとの部品を足していきます（`userdir.py`・`basic.py`・`wordpress.py`・`jupyter.py`）。
別ユーザーでの作業は `su -`（パスワードが要る）の代わりに `sudo -u ユーザー` で行う仕組みが入っています。

## テスト

```bash
python test_auto.py
```

偽のサーバを使って、最後まで流れるか・2回目は飛ばすか・失敗で止まるか・パスワードを伏せるかを確認します。
