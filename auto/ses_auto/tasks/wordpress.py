"""課題4：WordPress（note「wordpressをインストール」＋先生のブログ「EC2でWordpressをインストールする」）。

note・手順書との違い（自動で動かすため）:
- phpMyAdmin の画面でデータベースを作る → `mysql` コマンドで作る（名前・照合順序は問題文のとおり）
- note の `cd /var/www &&wget …&&tar xzvf …` → 問題文の設置先に cd してから `wget …&&tar xzvf …`
  （手順書は note のまま。自動実行では /var/www だと失敗するため、先生のブログと同じ場所にする）
- ブラウザでのインストール画面・wp-config.php・記事の投稿 → WP-CLI（WordPress 用のコマンド）で行う
- 画像つきの記事を公開し、提出する URL（みんなが見られる方）を表示する
- uploads の作成と chmod 777 は note のまま
- 画像を取り込むために php-gd を入れる（Amazon Linux 2023 の PHP には最初から入っていない）
- 記事の URL の名前は英数字だけにする（日本語だと 404 になるため）。タイトルは問題文のまま
"""
import re
import shlex
import struct
import zlib

from ..engine import Step, StepFailed
from .common import http_auth, require

TITLE = "課題4：WordPress（データベース・展開・インストール・投稿）"
WP = "/usr/local/bin/wp"


def tiny_png(width=120, height=80, rgb=(70, 130, 200)):
    """投稿に付ける画像（単色の PNG）を作る"""
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))

    def chunk(t, data):
        return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def ascii_slug(title, fallback="post"):
    """記事の URL に使う名前（英数字とハイフンだけ）。
    日本語のままだと %e9… の URL になり、Amazon Linux 2023 の Apache＋PHP では 404 になる（2026-11-23 の本番で確認）"""
    s = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    return s or fallback


def steps(cfg, prefix="wordpress"):
    v = lambda k, d="": cfg.get("{}_{}".format(prefix, k), d)  # noqa: E731
    user = v("user")
    db = v("db_name")
    coll = v("db_collation", "utf8mb4_general_ci")
    target = (v("target_dir") or "/home/{}/{}/".format(user, cfg.get("public_dir", "www"))).rstrip("/")
    pub = v("public_dir") or cfg.get("public_dir", "www")
    sub = v("subdir")
    wpdir = target + "/wordpress"
    url = "http://{}/~{}/{}wordpress".format(cfg.host, user, (sub + "/") if sub else "")
    root_pw = cfg.get("mysql_root_password")
    title = v("site_title")
    admin = v("login_user")
    admin_pw = v("password")
    email = v("email")
    post_title = v("post_title")
    # Linux ユーザーのパスワード（課題2と同じユーザーなら課題2のもの）
    linux_pw = cfg.get("linux_password") if user == cfg.get("linux_user") else v("linux_password")
    q = shlex.quote
    wp = "cd {} && {}".format(q(wpdir), WP)

    def validate(ctx):
        if ctx.dry:
            return
        require(cfg, ["mysql_root_password"] + ["{}_{}".format(prefix, k) for k in
                ("user", "db_name", "site_title", "login_user", "password", "email", "post_title")], "課題4")
        if "XXX" in post_title.upper():
            raise StepFailed("投稿タイトル「{}」に XXX が残っています（ツールで自分の学籍番号に直してください）".format(post_title))
        if user != "ec2-user" and not linux_pw:
            raise StepFailed("ユーザー {} のパスワードがありません".format(user))

    slug = ascii_slug(post_title, "post-" + user)

    def make_post(ctx):
        """画像つきの記事を公開する（同じタイトルの記事があれば作らない）"""
        if ctx.dry:
            ctx.say("   （記事「{}」を画像つきで公開）".format(post_title))
            return
        r = ctx.run("{} post list --post_type=post --post_status=publish --fields=ID,post_title --format=csv".format(wp), user=user, quiet=True)
        pid = None
        for line in r.out.splitlines()[1:]:
            i, _, t = line.partition(",")
            if t.strip().strip('"') == post_title:
                pid = i.strip()
        if pid:
            ctx.say("   → 同じタイトルの記事がもうあります（ID {}）".format(pid))
            r = ctx.run("{} post get {} --field=post_name".format(wp, pid), user=user, quiet=True)
            if r.ok and r.out.strip() != slug:
                ctx.run("{} post update {} --post_name={}".format(wp, pid, q(slug)), user=user)
        else:
            # ツールで選んだ画像があればそれを、無ければ単色の PNG を作って載せる
            chosen = cfg.get("wordpress_image_b64")
            b64 = chosen or __import__("base64").b64encode(tiny_png()).decode("ascii")
            ext = (cfg.get("wordpress_image_ext") or "jpg") if chosen else "png"
            img = "/tmp/ses-{}.{}".format(user, ext)
            if chosen:
                ctx.say("   ツールで選んだ画像（{}・約 {} KB）を使います".format(cfg.get("wordpress_image_name") or "画像", len(b64) * 3 // 4 // 1024))
            # 1回のコマンドに入れられる長さには上限があるので、少しずつ書き込んでから戻す
            part = "/tmp/ses-{}.b64".format(user)
            for i in range(0, len(b64), 60000):
                ctx.run("printf %s {} {} {}".format(b64[i:i + 60000], ">" if i == 0 else ">>", part), user=user, quiet=True)
            r = ctx.run("base64 -d {} > {} && rm -f {} && {} media import {} --porcelain".format(part, img, part, wp, img), user=user, quiet=True)
            if not r.ok:
                raise StepFailed("画像を WordPress に取り込めませんでした: " + (r.out or "")[-300:])
            aid = r.out.strip().splitlines()[-1]
            r = ctx.run("{} eval {}".format(wp, q("echo wp_get_attachment_url({});".format(aid))), user=user, quiet=True)
            img_url = r.out.strip().splitlines()[-1] if r.ok and r.out.strip() else ""
            ctx.say("   画像を取り込みました: " + img_url)
            content = '<!-- wp:image --><figure class="wp-block-image"><img src="{}" alt=""/></figure><!-- /wp:image -->'.format(img_url)
            r = ctx.run("{} post create --post_type=post --post_status=publish --post_title={} --post_name={} --post_content={} --porcelain".format(
                wp, q(post_title), q(slug), q(content)), user=user)
            if not r.ok:
                raise StepFailed("記事を作れませんでした")
            pid = r.out.strip().splitlines()[-1]
        r = ctx.run("{} eval {}".format(wp, q("echo get_permalink({});".format(pid))), user=user, quiet=True)
        link = r.out.strip().splitlines()[-1] if r.ok and r.out.strip() else ""
        st, body = http_auth(link)
        if st != 200 or post_title not in body:
            # 念のため「?p=番号」の URL でも確かめる（こちらは URL の設定に関係なく開ける）
            alt = "{}/?p={}".format(url, pid)
            st2, body2 = http_auth(alt)
            if st2 == 200 and post_title in body2:
                ctx.say("   （{} は開けなかったので ?p= の URL を使います）".format(link))
                link, st, body = alt, st2, body2
        if st != 200 or post_title not in body:
            raise StepFailed("記事のページ {} が表示できません（状態 {}）".format(link, st))
        ctx.post_url = link
        ctx.say("   ✓ 提出するURL（みんなが見られる方）: " + link)
        ctx.link("提出するURL（画像つきの記事）", link, "記事「{}」".format(post_title), submit=True)
        ctx.link("WordPress の管理画面（ログイン）", url + "/wp-login.php", "", creds=[("ユーザー名", admin, False), ("パスワード", admin_pw, True)])

    is_ec2 = user == "ec2-user"
    out = [
        Step("check", "課題4の値を確認", action=validate,
             note="ユーザー {} ／ DB {}（{}）／ 設置先 {}".format(user, db, coll, target)),
        Step("db", "データベース {} を作成".format(db),
             ["MYSQL_PWD={} mysql -uroot -e {}".format(q(root_pw), q("CREATE DATABASE IF NOT EXISTS `{}` CHARACTER SET utf8mb4 COLLATE {};".format(db, coll)))],
             note="note では phpMyAdmin の画面で作る部分"),
    ]
    if not is_ec2:
        out += [
            Step("useradd", "ユーザー {} を用意".format(user),
                 ["sudo useradd " + q(user), "echo {} | sudo chpasswd".format(q(user + ":" + (linux_pw or "")))],
                 skip_if="id " + q(user), note="課題2で作ったユーザーなら飛ばします"),
        ]
    out += [
        Step("home", "ホームの権限 755 と公開ディレクトリ",
             ["cd && cd ../ && chmod 755 {}/".format(q(user)), "mkdir -p {}".format(q(target))], user=user),
        Step("download", "WordPress をダウンロードして展開",
             ["cd {}&&wget https://ja.wordpress.org/latest-ja.tar.gz&&tar xzvf latest-ja.tar.gz".format(q(target))],
             user=user, skip_if="test -f {}/wp-load.php".format(q(wpdir)),
             note="note は cd /var/www。自動実行では問題文の設置先で展開します（先生のブログと同じ場所）"),
        Step("uploads", "画像アップロード用ディレクトリ（chmod 777）",
             ["cd {}/wp-content/&&mkdir -p uploads&&chmod 777 uploads/".format(q(wpdir))], user=user),
        Step("wpcli", "WP-CLI（WordPress 用のコマンド）を入れる",
             ["curl -sSLo /tmp/wp-cli.phar https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar",
              "sudo install -m 755 /tmp/wp-cli.phar " + WP, WP + " --version"],
             skip_if="test -x " + WP),
        Step("config", "wp-config.php を作る（データベース名・root・パスワード）",
             ["{} config create --dbname={} --dbuser=root --dbpass={} --dbhost=localhost --locale=ja".format(wp, q(db), q(root_pw))],
             user=user, skip_if="test -f {}/wp-config.php".format(q(wpdir)),
             note="手順書ではブラウザの画面で入れて、書き込めなければ vi で貼る部分"),
        Step("install", "WordPress をインストール（サイトのタイトル・ユーザー名・パスワード・メール）",
             ["{} core install --url={} --title={} --admin_user={} --admin_password={} --admin_email={} --skip-email".format(
                 wp, q(url), q(title), q(admin), q(admin_pw), q(email)),
              "{} option update blog_public 0".format(wp)],
             user=user, skip_if="{} core is-installed".format(wp),
             note="blog_public 0 ＝「検索エンジンがサイトをインデックスしないようにする」にチェック"),
        Step("php-gd", "画像を扱う PHP の部品（GD）を入れる",
             ["sudo yum install -y php-gd", "sudo systemctl try-restart php-fpm", "sudo systemctl restart httpd"],
             skip_if="php -m | grep -qi '^gd$'",
             note="WordPress が画像の縮小版を作るのに必要（note には無い。2026-11-23 の本番で必要と分かった）"),
        Step("post", "画像つきの記事を公開", action=make_post),
        Step("site-check", "WordPress のサイトが開けるか確認", http=(url + "/", title),
             link_label="WordPress のサイト（トップページ）"),
    ]
    return out
