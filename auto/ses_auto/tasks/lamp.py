"""課題1：LAMP環境（note「LAMP環境を構築する」のコマンドを1つずつ実行）。

note との違い（自動で動かすため）:
- && でつながったコマンドは1つずつ実行する（どこで失敗したか分かるように）
- `sudo yum install wget` に -y を付ける（質問で止まらないように）
- `mysql -u root -p` → `set password …` を、手入力の要らない1つのコマンドにする（SQL 文は note と同じ）
- 途中からやり直せるように、終わっている手順は飛ばす。phpMyAdmin が途中で失敗していた場合は消してから入れ直す
- 動作確認（It works! と phpMyAdmin）を PC から自動で行う
"""
import re
import shlex

from ..engine import Step, StepFailed

TITLE = "課題1：LAMP環境（Apache・PHP・MySQL・phpMyAdmin）"
PMA_TGZ = "phpMyAdmin-latest-all-languages.tar.gz"


def _sql_quote(s):
    return s.replace("\\", "\\\\").replace("'", "\\'")


def mysql_policy_problems(pw):
    """MySQL 8 の初期設定（validate_password MEDIUM）で通らない理由のリスト。通るなら空"""
    out = []
    if len(pw) < 8:
        out.append("{}文字しかない".format(len(pw)))
    if not re.search(r"[A-Z]", pw):
        out.append("大文字がない")
    if not re.search(r"[a-z]", pw):
        out.append("小文字がない")
    if not re.search(r"[0-9]", pw):
        out.append("数字がない")
    if not re.search(r"[^A-Za-z0-9]", pw):
        out.append("記号がない")
    return out


def set_root_password(ctx):
    """mysqld.log から初期パスワードを読み取り、root のパスワードを試験のものに変える"""
    new = ctx.cfg.get("mysql_root_password")
    if not new:
        raise StepFailed("MySQL の root パスワード（mysql_root_password）が設定されていません")
    weak = mysql_policy_problems(new)
    if weak:
        raise StepFailed(
            "MySQL の root パスワード「{}」は MySQL のルールを満たしていません（{}）。"
            "MySQL 8 は「8文字以上・大文字・小文字・数字・記号を1つずつ」が必要です。"
            "ツールで root のパスワードを直して（例: Test2026@）、書き出し直してから実行してください".format("●●●●", "・".join(weak)))
    login_new = "MYSQL_PWD={} mysql -uroot -e 'select 1'".format(shlex.quote(new))
    if not ctx.dry and ctx.run(login_new, quiet=True).ok:
        ctx.say("   → root のパスワードはもう設定されています")
        return
    # note と同じコマンド。出力に初期パスワードが入っているので、伏せる準備ができるまで画面に流さない
    log_cmd = "sudo cat /var/log/mysqld.log | grep root"
    ctx.say("   $ " + log_cmd)
    r = ctx.run(log_cmd, quiet=True)
    found = re.findall(r"root@localhost:\s*(\S+)", r.out)
    temp = found[-1] if found else ("TEMP_PASSWORD" if ctx.dry else "")
    if not temp:
        raise StepFailed("mysqld.log に初期パスワード（root@localhost: …）が見つかりません")
    if not ctx.dry:
        ctx.secrets.append(temp)
    for line in r.out.strip().splitlines():
        ctx.say("   │ " + line)  # 初期パスワードは ●●●● になる
    ctx.say("   初期パスワードを読み取りました（●●●●）")
    sql = "set password for root@localhost = '{}';".format(_sql_quote(new))  # note と同じ SQL
    cmd = "MYSQL_PWD={} mysql --connect-expired-password -uroot -e {}".format(shlex.quote(temp), shlex.quote(sql))
    r = ctx.run(cmd)
    if not r.ok:
        ctx.say("   ✗ パスワードを変更できませんでした: " + ctx.mask((r.err or r.out).strip()[-300:]))
        raise StepFailed("MySQL root パスワードの変更")


def steps(cfg):
    host = cfg.host
    new_pw = cfg.get("mysql_root_password")
    return [
        Step("apache-install", "Apache をインストール",
             ["sudo yum install -y httpd"], skip_if="rpm -q httpd"),
        Step("apache-start", "Apache を起動・自動起動に設定",
             ["sudo systemctl start httpd", "sudo systemctl enable httpd"], check="systemctl is-active httpd"),
        Step("pip", "python3-pip をインストール（Jupyter 用）",
             ["sudo yum install python3-pip -y"], skip_if="rpm -q python3-pip"),
        Step("wget", "wget をインストール",
             ["sudo yum install -y wget"], skip_if="rpm -q wget", note="note は -y なし。自動で進めるため -y を付けています"),
        Step("it-works", "Apache が動いているか確認（It works!）",
             http=("http://{}/".format(host), "It works"),
             link_label="Apache（It works! のページ）"),
        Step("php", "PHP をインストールして Apache を再起動",
             ["sudo yum install -y php php-mbstring php-mysqlnd", "sudo systemctl restart httpd"],
             skip_if="rpm -q php php-mbstring php-mysqlnd"),
        Step("mysql-repo", "MySQL のリポジトリを登録",
             ["sudo rpm --import https://repo.mysql.com/RPM-GPG-KEY-mysql-2023",
              "sudo dnf -y localinstall https://dev.mysql.com/get/mysql80-community-release-el9-1.noarch.rpm"],
             skip_if="rpm -q mysql80-community-release"),
        Step("mysql-install", "MySQL をインストール",
             ["sudo dnf -y install mysql mysql-community-client",
              "sudo yum -y install mysql mysql-devel mysql-server"],
             skip_if="test -x /usr/sbin/mysqld"),
        Step("mysql-start", "MySQL を起動・自動起動に設定",
             ["sudo systemctl start mysqld", "sudo systemctl enable mysqld"], check="systemctl is-active mysqld"),
        Step("mysql-password", "MySQL の root パスワードを変更",
             action=set_root_password,
             check="MYSQL_PWD={} mysql -uroot -e 'select 1'".format(shlex.quote(new_pw))),
        Step("phpmyadmin", "phpMyAdmin をインストール",
             ["if [ -d /var/www/html/phpMyAdmin ] && [ ! -f /var/www/html/phpMyAdmin/index.php ]; then sudo rm -rf /var/www/html/phpMyAdmin; fi; sudo rm -f /var/www/html/{}*".format(PMA_TGZ),
              "cd /var/www/html&&sudo wget https://www.phpmyadmin.net/downloads/{t}&&sudo mkdir phpMyAdmin && sudo tar -xvzf {t} -C phpMyAdmin --strip-components 1&&sudo rm {t}".format(t=PMA_TGZ)],
             skip_if="test -f /var/www/html/phpMyAdmin/index.php",
             note="1行目は、前回途中で止まったときの片付け。2行目は note のコマンドそのまま"),
        Step("phpmyadmin-check", "phpMyAdmin が開けるか確認",
             http=("http://{}/phpMyAdmin/".format(host), "phpMyAdmin"),
             link_label="提出するURL（phpMyAdmin のログイン）", link_creds=[("ユーザー名", "root", False), ("パスワード", new_pw, True)]),
    ]
