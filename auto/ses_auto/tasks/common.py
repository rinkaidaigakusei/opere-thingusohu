"""課題の部品で共通に使うもの。"""
import base64
import shlex
import urllib.error
import urllib.request

from ..engine import StepFailed

TOKENS = ("学籍番号", "publicDNS", "学校の自分のメールアドレス")


def require(cfg, names, task_label):
    """必要な値がそろっているか、問題文の伏せ字（学籍番号など）が残っていないかを確認する"""
    for n in names:
        v = cfg.get(n)
        if not v:
            raise StepFailed("{}の値 {} が入っていません（ツールの「自動実行に渡す」欄で入れてください）".format(task_label, n))
        for t in TOKENS:
            if t in v:
                raise StepFailed("{} に「{}」がそのまま残っています（ツールで実際の値を入れてから書き出してください）".format(n, t))


def write_file_cmd(path, content):
    """ファイルに内容を書き込むコマンド（1行ずつ printf で。改行・記号もそのまま）"""
    lines = " ".join(shlex.quote(l) for l in content.splitlines()) or "''"
    return "printf '%s\\n' {} > {}".format(lines, shlex.quote(path))


def http_auth(url, user=None, password=None, timeout=15):
    """Basic認証つきで開く。(状態番号, 中身)。つながらなければ (None, エラー)"""
    req = urllib.request.Request(url)
    if user is not None:
        token = base64.b64encode("{}:{}".format(user, password).encode("utf-8")).decode("ascii")
        req.add_header("Authorization", "Basic " + token)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            body = ""
        return e.code, body
    except Exception as e:  # noqa: BLE001
        return None, str(e)
