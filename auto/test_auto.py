"""自動実行のテスト（実際のサーバには接続しない）。実行: python test_auto.py"""
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ses_auto import config as C  # noqa: E402
from ses_auto.engine import Context, StepFailed, run_steps  # noqa: E402
from ses_auto.remote import DryRunner, Result, as_user  # noqa: E402
from ses_auto.tasks import lamp  # noqa: E402

passed = failed = 0


def eq(label, a, b):
    global passed, failed
    if a == b:
        passed += 1
    else:
        failed += 1
        print("  NG {}: expected {!r} / actual {!r}".format(label, b, a))


DNS = "ec2-198-51-100-10.compute-1.amazonaws.com"

# ssh の行の読み取り
eq("ssh の行", C.parse_ssh_line('ssh -i "test.pem" ec2-user@' + DNS), ("test.pem", "ec2-user", DNS))
eq("ssh の行（ターミナル出力）", C.parse_ssh_line('~ $ ssh -i "a b.pem" ec2-user@' + DNS + " The authenticity"), ("a b.pem", "ec2-user", DNS))

# 別ユーザーでの実行
eq("ec2-user はそのまま", as_user("ls", "ec2-user"), "ls")
eq("別ユーザーは sudo -u", as_user("cd www/&&ls", "taro"), "sudo -u taro -H bash -lc 'cd www/&&ls'")

# ツールの書き出しファイルの読み込み
cfg_json = {"version": 1, "title": "テスト", "vars": {"public_dns": DNS, "ssh_command": 'ssh -i "nokey.pem" ec2-user@' + DNS, "mysql_root_password": "Pw12@xyz"}, "tasks": [{"number": 1, "type": "lamp"}]}
with tempfile.TemporaryDirectory() as d:
    p = Path(d) / "c.json"
    p.write_text(json.dumps(cfg_json), encoding="utf-8")
    cfg = C.load(str(p))
eq("設定: ホスト", cfg.host, DNS)
eq("設定: パスワード", cfg.get("mysql_root_password"), "Pw12@xyz")
eq("設定: パスワードは伏せる対象", cfg.secrets(), ["Pw12@xyz"])

# 書き出した設定ファイルを自動で探す（いちばん新しいもの・Chrome の (1) 付きも）
import os, time  # noqa: E401,E402
with tempfile.TemporaryDirectory() as d:
    sub = Path(d) / "Downloads" / "フォルダ"
    sub.mkdir(parents=True)
    old = sub / "ses-auto-config.json"
    new = sub / "ses-auto-config (1).json"
    old.write_text("{}", encoding="utf-8")
    new.write_text("{}", encoding="utf-8")
    os.utime(old, (time.time() - 100, time.time() - 100))
    real_home = Path.home
    Path.home = staticmethod(lambda: Path(d))
    try:
        eq("最新の設定ファイルを見つける", C.find_latest_config(), str(new))
        os.utime(new, (time.time() - 90000, time.time() - 90000))
        os.utime(old, (time.time() - 90000, time.time() - 90000))
        eq("1日より古い設定は使わない", C.find_latest_config(), None)
    finally:
        Path.home = real_home


# 本番に近い動き：偽のサーバ（コマンドごとに結果を返す）で課題1を最後まで流す
class FakeServer:
    dry = False

    def __init__(self, done=()):
        self.done = set(done)
        self.commands = []
        self.pw_set = False

    def run(self, cmd, timeout=0, quiet=False, on_line=None):
        self.commands.append(cmd)
        if cmd.startswith("rpm -q") or cmd.startswith("test "):
            return Result(0 if cmd in self.done else 1)
        if "mysql -uroot -e 'select 1'" in cmd:
            return Result(0 if self.pw_set else 1)
        if "grep root" in cmd:
            return Result(0, "2026-11-23T01:00:00Z 6 [Note] [MY-010454] [Server] A temporary password is generated for root@localhost: Tmp;xy9Q\n")
        if "--connect-expired-password" in cmd:
            self.pw_set = "Tmp;xy9Q" in cmd and "Pw12@xyz" in cmd
            return Result(0 if self.pw_set else 1)
        # サーバの返事を1行ずつ流す（yum は数行、tar -xvzf は何千行）
        lines = ["phpMyAdmin/file{}.php".format(i) for i in range(3000)] if "tar -xvzf" in cmd else ["Installing ...", "Complete!"]
        if on_line and not quiet:
            for line in lines:
                on_line(line)
        return Result(0, "\n".join(lines) + "\n")

    def close(self):
        pass


import ses_auto.engine as E  # noqa: E402
E.http_get = lambda url, timeout=15: (200, "It works! phpMyAdmin")

srv = FakeServer()
cfg.host = DNS
ctx = Context(srv, cfg)
shown = []
_mask = ctx.mask
ctx.say = lambda text="": shown.append(_mask(str(text)))  # 画面に出る文字を記録（本物と同じく伏せ字をかける）
run_steps(ctx, lamp.TITLE, lamp.steps(cfg))
screen = "\n".join(shown)
eq("サーバの返事を画面に流す", "   │ Complete!" in screen, True)
eq("長い出力は省略する", "（全部で 3000 行。最後の 5 行）" in screen and "phpMyAdmin/file2999.php" in screen and "phpMyAdmin/file1500.php" not in screen, True)
eq("初期パスワードは画面に出ない", "Tmp;xy9Q" in screen, False)
eq("root パスワードは画面に出ない", "Pw12@xyz" in screen, False)
eq("mysqld.log の行は伏せ字で出る", "root@localhost: ●●●●" in screen, True)
eq("初期パスワードを読み取って変更できた", srv.pw_set, True)
eq("初期パスワードもログで伏せる", "Tmp;xy9Q" in ctx.secrets, True)
eq("note の phpMyAdmin コマンドをそのまま実行", any(c.startswith("cd /var/www/html&&sudo wget") for c in srv.commands), True)

# もう一度実行すると、終わっている手順は飛ばす
srv2 = FakeServer(done={"rpm -q httpd", "rpm -q python3-pip", "rpm -q wget", "rpm -q php php-mbstring php-mysqlnd",
                        "rpm -q mysql80-community-release", "test -x /usr/sbin/mysqld", "test -f /var/www/html/phpMyAdmin/index.php"})
srv2.pw_set = True
ctx2 = Context(srv2, cfg)
ctx2.say = lambda *a, **k: None
run_steps(ctx2, lamp.TITLE, lamp.steps(cfg))
eq("2回目: yum install はしない", any("yum install" in c or "dnf -y" in c for c in srv2.commands), False)
eq("2回目: パスワードは変更しない", any("--connect-expired-password" in c for c in srv2.commands), False)

# 失敗したら止まる
class Broken(FakeServer):
    def run(self, cmd, timeout=0, quiet=False, on_line=None):
        if cmd == "sudo yum install -y php php-mbstring php-mysqlnd":
            self.commands.append(cmd)
            return Result(1, "", "Error: Unable to find a match")
        return super().run(cmd, timeout, quiet, on_line)

srv3 = Broken()
ctx3 = Context(srv3, cfg)
ctx3.say = lambda *a, **k: None
try:
    run_steps(ctx3, lamp.TITLE, lamp.steps(cfg))
    eq("失敗で止まる", False, True)
except StepFailed as e:
    eq("失敗で止まる（PHP）", "PHP" in str(e), True)
    eq("MySQL には進まない", any("mysql80" in c or "mysqld" in c for c in srv3.commands), False)

# It works! の確認：Amazon Linux 2023 は 403 で It works! を返す（2026-11-23 の本番で判明）
import http.server, threading  # noqa: E401,E402
import importlib  # noqa: E402
E2 = importlib.reload(E)  # 本物の http_get に戻す


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<html><body><h1>It works!</h1></body></html>" if self.path == "/" else b"Not Found"
        self.send_response(403 if self.path == "/" else 404)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


httpd = http.server.HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
port = httpd.server_address[1]
st, body = E2.http_get("http://127.0.0.1:{}/".format(port))
eq("403 でもページの中身を読む", (st, "It works!" in body), (403, True))
ctx4 = E2.Context(FakeServer(), cfg)
ctx4.say = lambda *a, **k: None
E2.run_steps(ctx4, "t", [E2.Step("w", "It works!", http=("http://127.0.0.1:{}/".format(port), "It works"))])
eq("403 + It works! は成功扱い", True, True)
try:
    E2.run_steps(ctx4, "t", [E2.Step("w", "x", http=("http://127.0.0.1:{}/nothing".format(port), "It works"))])
    eq("It works! が無ければ止まる", False, True)
except E2.StepFailed:
    eq("It works! が無ければ止まる", True, True)
httpd.shutdown()
try:
    E2.run_steps(ctx4, "t", [E2.Step("w", "x", http=("http://127.0.0.1:{}/".format(port), "It works"))])
    eq("つながらなければ止まる", False, True)
except E2.StepFailed:
    eq("つながらなければ止まる", True, True)

# 課題2（ユーザーディレクトリ）
from ses_auto.tasks import userdir  # noqa: E402
ucfg = C.Config(host=DNS, values={"linux_user": "taro", "linux_password": "Pw12@xyz", "public_dir": "www",
                                  "index_file_name": "index.php", "index_file_content": "HelloWorld 9425001\n<?php phpinfo();?>"})
class UFake(FakeServer):
    """課題2用：ユーザーや userdir.conf の状態を覚えて、「もう終わっているか」に正しく答える"""

    def run(self, cmd, timeout=0, quiet=False, on_line=None):
        if cmd.startswith("id "):
            self.commands.append(cmd)
            return Result(0 if any(c.startswith("sudo useradd") for c in self.commands) else 1)
        if cmd.startswith("grep -Eq '^\\s*UserDir"):
            self.commands.append(cmd)
            return Result(0 if any("sudo sed -i" in c for c in self.commands) else 1)
        if "test -d /home/" in cmd:
            self.commands.append(cmd)
            return Result(0 if any("mkdir" in c for c in self.commands) else 1)
        return super().run(cmd, timeout, quiet, on_line)


usrv = UFake()
uctx = E2.Context(usrv, ucfg)
uctx.say = lambda *a, **k: None
E2.http_get = lambda url, timeout=15: (200, "HelloWorld 9425001 PHP Version 8.4")
E2.run_steps(uctx, userdir.TITLE, userdir.steps(ucfg))
cmds = "\n".join(usrv.commands)
eq("課題2: useradd", "sudo useradd taro" in cmds, True)
eq("課題2: chpasswd", "echo taro:Pw12@xyz | sudo chpasswd" in cmds, True)
eq("課題2: userdir.conf を sed で書き換え", cmds.count("sudo sed -i") == 3 and "userdir.conf.bak" in cmds, True)
eq("課題2: 755 と mkdir と index は taro として", all(any(k in c and c.startswith("sudo -u taro") for c in usrv.commands) for k in ("chmod 755", "mkdir www", "index.php")), True)
eq("課題2: 表示を確認する文字", userdir._expect_text("HelloWorld 9425001\n<?php phpinfo();?>"), "HelloWorld 9425001")
eq("課題2: phpinfo だけなら PHP Version", userdir._expect_text("<?php phpinfo();?>"), "PHP Version")
bad = C.Config(host=DNS, values=dict(ucfg.values, index_file_content="Hello 学籍番号"))
bsrv = UFake()
bctx = E2.Context(bsrv, bad)
bctx.say = lambda *a, **k: None
try:
    E2.run_steps(bctx, userdir.TITLE, userdir.steps(bad))
    eq("課題2: 学籍番号が残っていたら止まる", False, True)
except Exception as ex:  # noqa: BLE001  （engine を読み直しているので StepFailed のクラスが2つある）
    eq("課題2: 学籍番号が残っていたら最初に止まる", ("学籍番号" in str(ex), bsrv.commands), (True, []))
# 特殊な文字を含むパスワードも安全に渡す
q = C.Config(host=DNS, values=dict(ucfg.values, linux_password="a'b;c d"))
eq("課題2: 記号入りパスワードは引用して渡す", [c for s in userdir.steps(q) for c in s.cmds if "chpasswd" in c], ["echo 'taro:a'\"'\"'b;c d' | sudo chpasswd"])

# 課題3〜5
from ses_auto.tasks import basic, wordpress, jupyter, common  # noqa: E402
import ses_auto.tasks.basic as B  # noqa: E402
import ses_auto.tasks.wordpress as W  # noqa: E402
allv = dict(ucfg.values, basic_auth_owner="taro", basic_auth_parent_dir="www", basic_auth_dir="security", basic_auth_id="member01",
            basic_auth_password="Bp12@x", student_id="9425001", mysql_root_password="Pw12@xyz",
            wordpress_user="taro", wordpress_db_name="wordpress", wordpress_db_collation="utf8mb4_general_ci", wordpress_target_dir="/home/taro/www/",
            wordpress_site_title="9425001", wordpress_login_user="ds9425001", wordpress_password="Wp12@x", wordpress_email="me@example.com",
            wordpress_post_title="HelloWorld 9425001", jupyter_user="taro", jupyter_password="Jp12@x", jupyter_port="8888")
acfg = C.Config(host=DNS, values=allv)


def run_task(mod, fake, cfgx=acfg):
    fake.commands.append("sudo useradd taro")  # 課題2でユーザーを作ってある状態から始める
    cx = E2.Context(fake, cfgx)
    cx.say = lambda *a, **k: None
    import ses_auto.engine as EE
    EE.run_steps(cx, mod.TITLE, mod.steps(cfgx))
    return cx


# Basic認証の確認：パスワードなし→401、あり→200、フォルダ→一覧が出ない
calls = []
def fake_auth(url, user=None, password=None, timeout=15):  # noqa: E302
    calls.append((url, user))
    if user is None:
        return 401, "Unauthorized"
    return (200, "Security Page : 9425001") if url.endswith("secure.html") else (403, "Forbidden")
B.http_auth = fake_auth
run_task(basic, UFake())
eq("課題3: 3回確認する", [(u.rsplit("/~", 1)[1], who) for u, who in calls], [("taro/security/secure.html", None), ("taro/security/secure.html", "member01"), ("taro/security/", "member01")])
B.http_auth = lambda url, user=None, password=None, timeout=15: (200, "Security Page")  # パスワードなしでも開ける＝失敗
try:
    run_task(basic, UFake())
    eq("課題3: パスワードなしで開けたら止まる", False, True)
except Exception as ex:  # noqa: BLE001
    eq("課題3: パスワードなしで開けたら止まる", "パスワードなしで開けて" in str(ex), True)
B.http_auth = lambda url, user=None, password=None, timeout=15: (401, "") if user is None else (200, "Security Page <title>Index of /</title>")
try:
    run_task(basic, UFake())
    eq("課題3: ファイル一覧が見えたら止まる", False, True)
except Exception as ex:  # noqa: BLE001
    eq("課題3: ファイル一覧が見えたら止まる", "ファイル一覧" in str(ex), True)


# WordPress：記事の作成（画像を取り込み → 記事を公開 → URL を確認）
class WFake(UFake):
    def run(self, cmd, timeout=0, quiet=False, on_line=None):
        if ("test -f" in cmd or "core is-installed" in cmd or "test -x /usr/local/bin/wp" in cmd) and quiet:  # 「もう終わっているか」の確認（quiet）だけ
            self.commands.append(cmd); return Result(1)  # まだ入っていない状態から
        if "post list" in cmd:
            self.commands.append(cmd); return Result(0, "ID,post_title\n")
        if "media import" in cmd:
            self.commands.append(cmd); return Result(0, "15\n")
        if "wp_get_attachment_url" in cmd:
            self.commands.append(cmd); return Result(0, "http://x/~taro/wordpress/wp-content/uploads/2026/11/ses-taro.png\n")
        if "post create" in cmd:
            self.commands.append(cmd); return Result(0, "21\n")
        if "get_permalink" in cmd:
            self.commands.append(cmd); return Result(0, "http://x/~taro/wordpress/?p=21\n")
        return super().run(cmd, timeout, quiet, on_line)


W.http_auth = lambda url, user=None, password=None, timeout=15: (200, "HelloWorld 9425001")
E2.http_get = lambda url, timeout=15: (200, "<title>9425001</title>")
import ses_auto.engine as EE  # noqa: E402
EE.http_get = E2.http_get
wf = WFake()
wctx = run_task(wordpress, wf)
eq("課題4: 提出URL", wctx.post_url, "http://x/~taro/wordpress/?p=21")
wc = "\n".join(wf.commands)
eq("課題4: DB作成", "CREATE DATABASE IF NOT EXISTS `wordpress` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;" in wc, True)
eq("課題4: 設置先で wget（/var/www ではない）", "cd /home/taro/www&&wget https://ja.wordpress.org/latest-ja.tar.gz&&tar xzvf latest-ja.tar.gz" in wc and "/var/www &&wget" not in wc, True)
eq("課題4: 記事に画像を入れる", "wp-content/uploads/2026/11/ses-taro.png" in wc and "post create" in wc, True)
eq("課題4: 検索エンジンにインデックスさせない", "option update blog_public 0" in wc, True)
try:
    run_task(wordpress, WFake(), C.Config(host=DNS, values=dict(allv, wordpress_post_title="HelloWorld 9425XXX")))
    eq("課題4: タイトルに XXX が残っていたら止まる", False, True)
except Exception as ex:  # noqa: BLE001
    eq("課題4: タイトルに XXX が残っていたら止まる", "XXX" in str(ex), True)

# Jupyter：パスワード設定とノートブック実行のコマンド
jcmds = [c for s in jupyter.steps(acfg) for c in s.cmds]
eq("課題5: pip install notebook", "pip install notebook" in jcmds, True)
eq("課題5: パスワードは設定ファイルへ", any("jupyter_server_config.json" in c and "Jp12@x" in c for c in jcmds), True)
eq("課題5: SSH を切っても止まらない起動", any("setsid nohup" in c and "--ip='0.0.0.0'" in c for c in jcmds), True)
eq("課題5: ノートブックを実行", any("nbconvert --to notebook --execute" in c for c in jcmds), True)
eq("課題5: プログラムが空なら用意したもの", any("Hello, Jupyter!" in c for c in jcmds), True)
mine = C.Config(host=DNS, values=dict(allv, jupyter_program="x = 6 * 7\nprint('answer', x)"))
mcmds = [c for s in jupyter.steps(mine) for c in s.cmds]
eq("課題5: ツールで書いたプログラムを使う", any("x = 6 * 7" in c for c in mcmds) and not any("Hello, Jupyter!" in c for c in mcmds), True)

# 課題4：ツールで選んだ画像を、少しずつ書き込んでから取り込む（1回のコマンドの長さの上限があるため）
import base64 as _b64  # noqa: E402
big = _b64.b64encode(bytes(range(256)) * 400).decode("ascii")  # 約 136KB（3回に分かれる）
wf2 = WFake()
run_task(wordpress, wf2, C.Config(host=DNS, values=dict(allv, wordpress_image_b64=big, wordpress_image_ext="jpg", wordpress_image_name="cat.jpg")))
parts = [c for c in wf2.commands if "/tmp/ses-taro.b64" in c and "printf %s" in c]
eq("課題4: 選んだ画像を分けて書き込む", (len(parts), ">> /tmp" in parts[1], all(len(c) < 70000 for c in parts)), (3, True, True))
eq("課題4: 選んだ画像（jpg）を取り込む", any("base64 -d /tmp/ses-taro.b64 > /tmp/ses-taro.jpg" in c and "media import" in c for c in wf2.commands), True)

# リンク一覧：ツール（js/links-page.js）がブラウザの中で作る一覧が、自動実行の一覧と同じになるか（node があるときだけ）
import shutil  # noqa: E402
import subprocess  # noqa: E402
from ses_auto import links as L  # noqa: E402
NODE = shutil.which("node")
if NODE:
    class WDate(WFake):
        """本番と同じく、記事の URL が日付入りになる"""
        def run(self, cmd, timeout=0, quiet=False, on_line=None):
            if "get_permalink" in cmd:
                self.commands.append(cmd)
                return Result(0, "http://{}/~taro/wordpress/index.php/2026/12/22/helloworld-9425001/\n".format(DNS))
            return super().run(cmd, timeout, quiet, on_line)

    B.http_auth = fake_auth
    W.http_auth = lambda url, user=None, password=None, timeout=15: (200, "HelloWorld 9425001")
    EE.http_get = lambda url, timeout=15: (200, "It works! phpMyAdmin HelloWorld 9425001 <title>9425001</title> Jupyter")
    py_links = []
    for mod, fake in ((lamp, FakeServer()), (userdir, UFake()), (basic, UFake()), (wordpress, WDate()), (jupyter, FakeServer())):
        py_links += run_task(mod, fake).links
    js = ("const LP=require(process.argv[1]);const a=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const l=LP.build(a.vars,a.tasks,a.host);process.stdout.write(JSON.stringify({links:l,html:LP.html(a.links||l,a.title)}))")
    page_js = Path(__file__).resolve().parent.parent / "js" / "links-page.js"

    def node(payload):
        r = subprocess.run([NODE, "-e", js, str(page_js)], input=json.dumps(payload), capture_output=True, encoding="utf-8")
        return json.loads(r.stdout)

    tasks5 = ["lamp", "userdir", "basic", "wordpress", "jupyter"]
    js_links = node({"vars": allv, "tasks": tasks5, "host": DNS})["links"]
    slug = W.ascii_slug(allv["wordpress_post_title"])
    eq("リンク一覧: 記事の名前（Python と JS）", slug, "helloworld-9425001")
    wp_js = [x["url"] for x in js_links if "?name=" in x["url"]]
    eq("リンク一覧: ツールの記事URLは ?name=名前", wp_js, ["http://{}/~taro/wordpress/?name={}".format(DNS, slug)])
    # 記事の URL だけは、日付の入った本物の URL と ?name= の違いがあるので、そろえてから比べる
    as_py = [(x["task"], x["label"], x["url"].replace("?name=" + slug, "index.php/2026/12/22/{}/".format(slug)), x["note"], x["submit"],
              [tuple(c) for c in x["creds"]]) for x in js_links]
    eq("リンク一覧: ツールと自動実行で同じ（課題・名前・URL・メモ・★・ID とパスワード）", as_py, [(t, lb, u, n, s, list(c)) for t, lb, u, n, s, c in py_links])
    # 同じリンクを渡せば、ページ（HTML）も1文字も違わない
    with tempfile.TemporaryDirectory() as d:
        c5 = Context(FakeServer(), acfg)
        c5.links = py_links
        py_html = L.write_html(c5, d, "模擬試験").read_text(encoding="utf-8")
    js_html = node({"vars": allv, "tasks": tasks5, "host": DNS, "title": "模擬試験",
                    "links": [{"task": t, "label": lb, "url": u, "note": n, "submit": s, "creds": c} for t, lb, u, n, s, c in py_links]})["html"]
    eq("リンク一覧: ページの中身が CloudShell の リンク一覧.html と同じ", js_html, py_html)
else:
    print("※ node が無いため、リンク一覧（ツールと自動実行）の比べ合わせはスキップしました")

# 実行する課題の選び方（ツールのチェックボックス）
import run as R  # noqa: E402
eq("チェックした課題だけ", R.choose_tasks(C.Config(auto_tasks=["userdir"]), ""), ["userdir"])
eq("--tasks が優先", R.choose_tasks(C.Config(auto_tasks=["userdir"]), "lamp"), ["lamp"])

# ログでパスワードを伏せる
eq("伏せ字", ctx.mask("pw is Pw12@xyz and Tmp;xy9Q"), "pw is ●●●● and ●●●●")

print("{} passed, {} failed".format(passed, failed))
sys.exit(1 if failed else 0)
