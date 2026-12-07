"""課題2：ユーザーディレクトリ（note「ユーザーディレクトリを開放する」＋先生のブログ「EC2でユーザディレクトリを開放する」）。

note との違い（自動で動かすため）:
- `sudo passwd ユーザー`（パスワードを2回打つ）→ `chpasswd` でパスワードを渡す
- `sudo vi +17 /etc/httpd/conf.d/userdir.conf` の手作業（17行目をコメントアウト、24行目を UserDir www、31行目を /home/*/www）
  → `sed` で同じ書き換えをする。行番号ではなく中身で探すので、行がずれていても大丈夫。元のファイルは .bak に残す
- `su - ユーザー` の代わりに、ec2-user から `sudo -u ユーザー` で実行する（パスワード入力が要らない）
- index ファイルは vi ではなく、内容を直接書き込む（先生のブログの vi index.php に当たる）
- 最後に PC から http://…/~ユーザー/ を開いて、内容が表示されるか確認する
"""
import re
import shlex

from ..engine import Step, StepFailed

TITLE = "課題2：ユーザーディレクトリ（ユーザー作成・userdir.conf・公開ページ）"
CONF = "/etc/httpd/conf.d/userdir.conf"


def _expect_text(content):
    """ページに表示されるはずの文字（PHP の部分やタグを除いた最初の行）"""
    for line in content.splitlines():
        if "<?" in line:
            continue
        text = re.sub(r"<[^>]+>", "", line).strip()
        if text:
            return text
    return "PHP Version"  # phpinfo() だけのページ


def check_values(cfg):
    names = ["linux_user", "linux_password", "public_dir", "index_file_name", "index_file_content"]
    for n in names:
        v = cfg.get(n)
        if not v:
            raise StepFailed("課題2の値 {} が入っていません（ツールの「自動実行に渡す」欄で入れてください）".format(n))
        if "学籍番号" in v or "publicDNS" in v:
            raise StepFailed("{} に「学籍番号」などがそのまま残っています（ツールの受験者情報に学籍番号を入れてから書き出してください）".format(n))


def steps(cfg):
    user = cfg.get("linux_user")
    pw = cfg.get("linux_password")
    pub = cfg.get("public_dir", "www")
    fname = cfg.get("index_file_name")
    content = cfg.get("index_file_content")
    u, q_pub = shlex.quote(user), shlex.quote(pub)
    home = "/home/" + user
    lines = " ".join(shlex.quote(l) for l in content.splitlines())

    def validate(ctx):
        check_values(cfg)  # この手順を作った設定そのものを確認する

    sed_cmds = [
        "sudo cp -n {c} {c}.bak".format(c=CONF),
        # 17行目：UserDir disabled をコメントアウト
        r"sudo sed -i 's/^\(\s*\)UserDir disabled/\1#UserDir disabled/' " + CONF,
        # 24行目：#UserDir public_html → UserDir www
        r"sudo sed -i 's/^\(\s*\)#\s*UserDir public_html/\1UserDir {p}/' ".format(p=pub) + CONF,
        # 31行目：<Directory "/home/*/public_html"> → <Directory "/home/*/www">
        "sudo sed -i 's#<Directory \"/home/\\*/public_html\">#<Directory \"/home/*/{p}\">#' ".format(p=pub) + CONF,
    ]
    conf_ok = ("grep -Eq '^\\s*UserDir {p}\\s*$' {c} && grep -Fq '<Directory \"/home/*/{p}\">' {c} && grep -Eq '^\\s*#UserDir disabled' {c}"
               .format(p=pub, c=CONF))

    return [
        Step("check", "課題2の値を確認", action=validate,
             note="ユーザー {} ／ 公開ディレクトリ {} ／ ファイル {}".format(user, pub, fname)),
        Step("useradd", "ユーザー {} を作成".format(user),
             ["sudo useradd " + u], skip_if="id " + u),
        Step("passwd", "ユーザー {} のパスワードを設定".format(user),
             ["echo {} | sudo chpasswd".format(shlex.quote(user + ":" + pw))],
             note="note の sudo passwd の代わり（パスワードは ●●●● で表示）"),
        Step("check-user", "ユーザーが作成できたか確認（/etc/passwd）",
             ["grep '^{}:' /etc/passwd".format(user)]),
        Step("userdir-conf", "userdir.conf を書き換える（17・24・31行目）",
             sed_cmds, skip_if=conf_ok, check=conf_ok,
             note="note では vi で手作業する部分。中身で探して同じ書き換えをします（元のファイルは userdir.conf.bak）"),
        Step("restart", "Apache を再起動",
             ["sudo systemctl restart httpd.service"], check="systemctl is-active httpd"),
        Step("chmod", "ホームディレクトリの権限を 755 に",
             ["cd && cd ../ && chmod 755 {}/".format(u)], user=user,
             check="test \"$(stat -c %a {})\" = 755".format(home)),
        Step("mkdir", "公開ディレクトリ {} を作成".format(pub),
             ["cd &&mkdir " + q_pub], user=user, skip_if="test -d {}/{}".format(home, pub)),
        Step("index", "{} を作成".format(fname),
             ["printf '%s\\n' {} > {}/{}/{}".format(lines, home, pub, shlex.quote(fname))], user=user,
             note="内容：" + content.replace("\n", " ／ ")),
        Step("index-check", "公開ページが表示されるか確認",
             http=("http://{}/~{}/".format(cfg.host, user), _expect_text(content)),
             link_label="提出するURL（ユーザーディレクトリの公開ページ）", link_note="「{}」が表示される".format(_expect_text(content)),
             link_creds=[("Linux ユーザー", user, False), ("パスワード", pw, True)]),
        # 課題では「…/~ユーザー/index.php」のようにファイル名まで入った URL のスクショを出すことがあるので、そちらも確認して一覧に出す
        Step("index-file-check", "ファイル名まで入れた URL でも開けるか確認",
             http=("http://{}/~{}/{}".format(cfg.host, user, fname), _expect_text(content)),
             link_label="ファイル名まで入れたURL（スクリーンショット用）"),
    ]
