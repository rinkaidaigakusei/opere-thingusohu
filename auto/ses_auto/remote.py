"""EC2 でコマンドを実行する部分。

- SshRunner: paramiko で SSH 接続して実行（本番）
- DryRunner: 実際には何も実行せず、実行するはずのコマンドを表示するだけ（確認用）
"""
import shlex
import sys


def as_user(cmd, user):
    """別のユーザーとして実行する（su - のパスワード入力の代わりに、ec2-user の sudo を使う）"""
    if not user or user == "ec2-user":
        return cmd
    return "sudo -u {} -H bash -lc {}".format(shlex.quote(user), shlex.quote(cmd))


class Result:
    def __init__(self, code, out="", err=""):
        self.code, self.out, self.err = code, out, err

    @property
    def ok(self):
        return self.code == 0


class SshRunner:
    def __init__(self, host, user, key_path):
        try:
            import paramiko  # noqa: F401
        except ImportError:
            sys.exit("paramiko が入っていません。次を実行してから、もう一度起動してください:\n  python -m pip install --user paramiko")
        import paramiko
        self.client = paramiko.SSHClient()
        # 初めて接続するサーバでも続ける（ssh で yes と答えるのと同じ）
        self.client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        self.client.connect(host, username=user, key_filename=key_path, timeout=20, look_for_keys=False, allow_agent=False)

    def run(self, cmd, timeout=1200, quiet=False, on_line=None):
        """コマンドを実行する。on_line を渡すと、サーバの返事（出力）を1行ずつその場で渡す（画面に流す用）"""
        stdin, stdout, stderr = self.client.exec_command(cmd, timeout=timeout)
        stdin.close()
        # エラーの出力（stderr）も、画面に出る順番どおりに一緒に受け取る
        stdout.channel.set_combine_stderr(True)
        out_lines = []
        for line in iter(stdout.readline, ""):
            out_lines.append(line)
            if on_line and not quiet:
                on_line(line.rstrip("\r\n"))
        code = stdout.channel.recv_exit_status()
        return Result(code, "".join(out_lines), "")

    def close(self):
        self.client.close()


class DryRunner:
    """何も実行しない。「もう終わっているか」の確認は全部「まだ」として扱う。"""

    dry = True

    def __init__(self, fake_outputs=None):
        self.fake = fake_outputs or {}
        self.commands = []

    def run(self, cmd, timeout=0, quiet=False, on_line=None):
        self.commands.append(cmd)
        for key, out in self.fake.items():
            if key in cmd:
                return Result(0, out)
        return Result(0, "")

    def close(self):
        pass
