"""手順を順番に実行する仕組み（全部の課題で共通）。

1つの手順（Step）は:
- skip_if : このコマンドが成功したら「もう終わっている」として飛ばす（途中からやり直せる）
- cmds    : 実行するコマンド（上から順に。失敗したらそこで止まる）
- action  : コマンドの結果を見て判断が必要なとき用の関数（MySQL の初期パスワードの読み取りなど）
- check   : 実行後にこのコマンドが成功すれば OK
- http    : 実行後に PC からこのURLを開いて、文字が含まれていれば OK
- user    : 実行するユーザー（省略時は ec2-user）
"""
import datetime
import urllib.request
from pathlib import Path

from .remote import as_user


class StepFailed(Exception):
    pass


class Step:
    def __init__(self, id, title, cmds=(), user=None, skip_if=None, check=None, http=None, action=None, note="", timeout=1500,
                 link_label="", link_note="", link_creds=()):
        self.id, self.title, self.cmds, self.user = id, title, list(cmds), user
        self.skip_if, self.check, self.http, self.action = skip_if, check, http, action
        self.note, self.timeout = note, timeout
        self.link_label, self.link_note, self.link_creds = link_label, link_note, list(link_creds)  # http の確認が通ったら一覧に出す名前・メモ


class Context:
    def __init__(self, runner, cfg, log_dir=None):
        self.runner, self.cfg = runner, cfg
        self.dry = getattr(runner, "dry", False)
        self.secrets = cfg.secrets()
        self.log_file = None
        self.task = ""
        self.links = []   # 最後に一覧で出すリンク [(課題, 名前, URL, メモ, 提出用か)]
        if log_dir:
            Path(log_dir).mkdir(parents=True, exist_ok=True)
            name = datetime.datetime.now().strftime("run-%Y%m%d-%H%M%S.log")
            self.log_file = Path(log_dir) / name

    def link(self, label, url, note="", submit=False, creds=()):
        """確認・提出に使うリンクを覚えておく（最後に一覧で表示し、リンク一覧.html にも書き出す）"""
        if url and not any(x[2] == url and x[0] == self.task for x in self.links):
            # creds: [(名前, 値, パスワードか)]。リンク一覧.html にだけ書く（画面と記録では ●●●● になる）
            self.links.append((self.task, label, url, note, submit or label.startswith("提出"), list(creds)))

    def mask(self, text):
        for s in sorted(self.secrets, key=len, reverse=True):
            text = text.replace(s, "●●●●")
        return text

    def say(self, text=""):
        text = self.mask(str(text))
        print(text, flush=True)
        if self.log_file:
            with open(self.log_file, "a", encoding="utf-8") as f:
                f.write(text + "\n")

    # 1つのコマンドで画面に流す行数の上限（tar -xvzf のように何千行も出るもの用）
    SHOW_HEAD = 60
    SHOW_EVERY = 1000
    SHOW_TAIL = 5

    def run(self, cmd, user=None, timeout=1500, quiet=False):
        full = as_user(cmd, user)
        if not quiet:
            self.say("   $ " + (cmd if not user else "（{} として）{}".format(user, cmd)))
        state = {"n": 0, "tail": []}

        def on_line(line):
            # サーバの返事を、ターミナルで手で打ったときと同じように1行ずつ流す
            state["n"] += 1
            n = state["n"]
            state["tail"] = (state["tail"] + [line])[-self.SHOW_TAIL:]
            if n <= self.SHOW_HEAD:
                self.say("   │ " + line)
            elif n == self.SHOW_HEAD + 1:
                self.say("   │ …（たくさん出ているので、途中は省略して表示します）")
            elif n % self.SHOW_EVERY == 0:
                self.say("   │ …（{} 行目）".format(n))

        r = self.runner.run(full, timeout=timeout, quiet=quiet, on_line=on_line)
        if state["n"] > self.SHOW_HEAD:
            self.say("   │ …（全部で {} 行。最後の {} 行）".format(state["n"], len(state["tail"])))
            for line in state["tail"]:
                self.say("   │ " + line)
        return r


def http_get(url, timeout=15):
    """(状態番号, 表示の中身) を返す。つながらなければ (None, エラー内容)。
    403 などでもページの中身は読む（Amazon Linux 2023 の It works! のページは 403 で返ってくるため）"""
    import urllib.error
    try:
        with urllib.request.urlopen(url, timeout=timeout) as res:
            return res.status, res.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            body = ""
        return e.code, body
    except Exception as e:  # noqa: BLE001
        return None, str(e)


def fail(ctx, step, cmd, r):
    ctx.say("   ✗ 失敗しました（終了コード {}）。上のサーバの返事に原因が出ています".format(r.code))
    raise StepFailed("{}：{}".format(step.title, cmd))


def run_steps(ctx, task_title, steps):
    ctx.say("")
    ctx.say("=" * 60)
    ctx.say(" " + task_title)
    ctx.say("=" * 60)
    ctx.task = task_title
    for i, step in enumerate(steps, 1):
        ctx.say("")
        ctx.say("[{}/{}] {}".format(i, len(steps), step.title))
        if step.note:
            ctx.say("   （{}）".format(step.note))
        if step.skip_if and not ctx.dry:
            if ctx.run(step.skip_if, user=step.user, quiet=True).ok:
                ctx.say("   → もう終わっているので飛ばします")
                continue
        for cmd in step.cmds:
            r = ctx.run(cmd, user=step.user, timeout=step.timeout)
            if not r.ok:
                fail(ctx, step, cmd, r)
        if step.action:
            step.action(ctx)
        if step.check and not ctx.dry:
            r = ctx.run(step.check, user=step.user, quiet=True)
            if not r.ok:
                ctx.say("   ✗ 実行後の確認に失敗しました: " + step.check)
                fail(ctx, step, step.check, r)
        if step.http:
            url, expect = step.http
            ctx.say("   PC から開いて確認: " + url)
            if not ctx.dry:
                status, body = http_get(url)
                # 判断は「表示の中身」で行う（It works! のページは 403 でも中身は正しい）
                if status is None:
                    ctx.say("   ✗ PC からつながりません（{}）".format(body[:120]))
                    ctx.say("     セキュリティグループで HTTP(80) を「任意の場所（0.0.0.0/0）」から許可しているか確認してください")
                    raise StepFailed("{}：{}".format(step.title, url))
                if expect and expect not in body:
                    ctx.say("   ✗ つながりましたが、「{}」が表示されません（状態 {}）".format(expect, status))
                    ctx.say("     ブラウザで {} を開いて、何が表示されるか確認してください".format(url))
                    raise StepFailed("{}：{}".format(step.title, url))
                ctx.say("   ブラウザで開くと「{}」が表示されます（状態 {}）".format(expect, status))
            ctx.link(step.link_label or step.title, url, step.link_note, creds=step.link_creds)
        ctx.say("   ✓ OK" if not ctx.dry else "   （確認モードなので実行していません）")
