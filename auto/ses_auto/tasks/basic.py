"""課題3：Basic認証＋DirectoryIndex を表示しない（先生のブログ「EC2でbasic認証をつける」「EC2でDirectoryIndexを廃止する」）。

ブログ・手順書との違い（自動で動かすため）:
- `sudo htpasswd -c .htpasswd ID`（パスワードを2回打つ）→ `-b` を付けてパスワードを渡す
- `sudo vi httpd.conf` で最後に追記 → `tee -a` で追記（もう書いてあれば何もしない）
- `su - ユーザー` → `sudo -u ユーザー`。secure.html は vi ではなく直接書き込む
- userdir.conf 33行目の `Indexes` を vi で消す → `sed` で Options の行から Indexes だけ消す（AllowOverride の行はそのまま）
- PC から「パスワードなしでは開けない」「ID とパスワードで開ける」「ファイル一覧が見えない」を確かめる
"""
import shlex

from ..engine import Step, StepFailed
from .common import http_auth, require, write_file_cmd

TITLE = "課題3：Basic認証（.htpasswd・httpd.conf・DirectoryIndex）"
HTTPD_CONF = "/etc/httpd/conf/httpd.conf"
USERDIR_CONF = "/etc/httpd/conf.d/userdir.conf"


def steps(cfg):
    owner = cfg.get("basic_auth_owner")
    parent = cfg.get("basic_auth_parent_dir", "www")
    d = cfg.get("basic_auth_dir")
    bid = cfg.get("basic_auth_id")
    bpw = cfg.get("basic_auth_password")
    sid = cfg.get("student_id")
    page = "Security Page : {}".format(sid) if sid else "Security Page"  # 先生のブログの例
    directory = '<Directory "/home/*/{}/{}">'.format(parent, d)
    block = "\n".join([directory, "AuthType Basic", 'AuthName "This page is member only"', 'AuthUserFile "conf/.htpasswd"', "Require valid-user", "</Directory>"])
    base_url = "http://{}/~{}/{}/".format(cfg.host, owner, d)

    def validate(ctx):
        require(cfg, ["basic_auth_owner", "basic_auth_dir", "basic_auth_id", "basic_auth_password"], "課題3")

    def verify(ctx):
        if ctx.dry:
            ctx.say("   PC から {} を開いて確認（パスワードなし→401、ID・パスワードあり→表示、一覧は出ない）".format(base_url))
            return
        st, _ = http_auth(base_url + "secure.html")
        ctx.say("   パスワードなしで開く → 状態 {}".format(st))
        if st != 401:
            raise StepFailed("パスワードなしで開けてしまいます（状態 {}）。httpd.conf の追記を確認してください".format(st))
        st, body = http_auth(base_url + "secure.html", bid, bpw)
        ctx.say("   ID・パスワードを入れて開く → 状態 {}".format(st))
        if st != 200 or "Security Page" not in body:
            raise StepFailed("ID・パスワードを入れても開けません（状態 {}）".format(st))
        st, body = http_auth(base_url, bid, bpw)
        ctx.say("   フォルダ（{}）を開く → 状態 {}".format(base_url, st))
        if "Index of" in body:
            raise StepFailed("フォルダの中身（ファイル一覧）が見えてしまいます。DirectoryIndex の設定を確認してください")
        ctx.say("   ✓ 提出するURL: " + base_url)
        creds = [("ID", bid, False), ("パスワード", bpw, True)]
        ctx.link("提出するURL（Basic認証をかけたフォルダ）", base_url, "開くと先に ID・パスワードを聞かれる（正しい動き）→ 入れると Forbidden（一覧が出ない）なら正しい", submit=True, creds=creds)
        ctx.link("認証をかけたページ（secure.html）", base_url + "secure.html", "", creds=creds)

    q_owner = shlex.quote(owner)
    return [
        Step("check", "課題3の値を確認", action=validate,
             note="対象 /home/{}/{}/{} ／ ID {}".format(owner, parent, d, bid)),
        Step("owner", "フォルダの持ち主 {} がいるか確認".format(owner), ["id " + q_owner],
             note="いなければ先に課題2を実行してください"),
        Step("htpasswd", "Basic認証の ID とパスワードを作る（.htpasswd）",
             ["cd /etc/httpd/conf&&sudo touch .htpasswd&&ls -la",
              "sudo htpasswd -b /etc/httpd/conf/.htpasswd {} {}".format(shlex.quote(bid), shlex.quote(bpw))],
             note="ブログの htpasswd -c（パスワードを2回打つ）の代わりに -b で渡す。-c は前の ID を消すので付けない"),
        Step("httpd-conf", "httpd.conf の最後に Basic認証の設定を追記",
             ["printf '%s\\n' {} | sudo tee -a {} > /dev/null".format(" ".join(shlex.quote(l) for l in [""] + block.splitlines()), HTTPD_CONF)],
             skip_if="grep -Fq {} {}".format(shlex.quote(directory), HTTPD_CONF),
             check="sudo apachectl configtest"),
        Step("page", "認証をかけるフォルダとページ（secure.html）を作る",
             ["cd && cd {p}/&&mkdir -p {d}&&cd {d}".format(p=shlex.quote(parent), d=shlex.quote(d)),
              write_file_cmd("/home/{}/{}/{}/secure.html".format(owner, parent, d), page)],
             user=owner, note="中身は先生のブログの例「Security Page : 学籍番号」"),
        Step("noindex", "DirectoryIndex（ファイル一覧）を表示しない（userdir.conf の Indexes を消す）",
             ["sudo cp -n {c} {c}.bak".format(c=USERDIR_CONF),
              r"sudo sed -i '/^\s*Options /s/ Indexes//' " + USERDIR_CONF],
             skip_if=r"! grep -Eq '^\s*Options .*\bIndexes\b' " + USERDIR_CONF,
             note="ブログでは vi +33 で手作業する部分"),
        Step("restart", "Apache を再起動して反映",
             ["sudo systemctl restart httpd.service"], check="systemctl is-active httpd"),
        Step("verify", "Basic認証と一覧が出ないことを PC から確認", action=verify),
    ]
