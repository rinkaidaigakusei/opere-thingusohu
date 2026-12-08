"""課題5：Jupyter Notebook（note「Jupyternotebookの設置」＋先生のブログ「EC2でjupter-notebookをインストールする」）。

note との違い（自動で動かすため）:
- `jupyter notebook password`（パスワードを2回打つ）→ 同じ設定ファイル（~/.jupyter/jupyter_server_config.json）に直接書き込む
- `jupyter notebook --ip='0.0.0.0' &` → SSH を切っても止まらないように nohup・setsid を付けて起動（ログは ~/.jupyter/jupyter.log。ホームに置くと Jupyter の画面に出てしまうので、隠しフォルダに置く）
  （`cd && … &` だと cd ごと裏に回り、外側の bash が SSH をつかんだまま終わらない（2026-11-23 本番で固まった）ので `cd; … &`）
- 問題文の「Jupyter ファイルを作成し、簡単な Python プログラムを実行」→ ノートブック（hello.ipynb）を作って nbconvert で実行・保存
- `su - ユーザー` → `sudo -u ユーザー`
"""
import json
import shlex

from ..engine import Step, StepFailed
from .common import require

TITLE = "課題5：Jupyter Notebook（インストール・パスワード・起動・プログラム実行）"
JUPYTER = "$HOME/.local/bin/jupyter"


DEFAULT_PROGRAM = 'print("Hello, Jupyter!")\ntotal = sum(range(1, 11))\nprint("1から10までの合計:", total)'

# 実行結果（print の出力など）を表示する小さなプログラム
SHOW_OUTPUTS = ("import json\n"
                "nb = json.load(open('hello.ipynb'))\n"
                "for c in nb['cells']:\n"
                "    for o in c.get('outputs', []):\n"
                "        print(''.join(o.get('text', '')).rstrip())")


def notebook_json(program=""):
    """ノートブックを作る。program はツールで書いた Python（空なら DEFAULT_PROGRAM）"""
    code = (program or DEFAULT_PROGRAM).replace("\r\n", "\n").strip("\n")
    lines = code.split("\n")
    cells = [
        {"cell_type": "markdown", "metadata": {}, "source": ["# Server Exam Support の確認用ノートブック"]},
        {"cell_type": "code", "execution_count": None, "metadata": {}, "outputs": [],
         "source": [line + "\n" for line in lines[:-1]] + lines[-1:]},
    ]
    return json.dumps({"cells": cells, "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"}},
                       "nbformat": 4, "nbformat_minor": 5}, ensure_ascii=False)


def steps(cfg):
    user = cfg.get("jupyter_user")
    pw = cfg.get("jupyter_password")
    port = cfg.get("jupyter_port", "8888")
    q = shlex.quote
    url = "http://{}:{}/".format(cfg.host, port)
    port_opt = "" if port == "8888" else " --port={}".format(port)

    def validate(ctx):
        require(cfg, ["jupyter_user", "jupyter_password"], "課題5")

    set_pw_py = "\n".join([
        "import json, os",
        "from jupyter_server.auth import passwd",
        "p = os.path.expanduser('~/.jupyter/jupyter_server_config.json')",
        "os.makedirs(os.path.dirname(p), exist_ok=True)",
        "c = json.load(open(p)) if os.path.exists(p) else {}",
        "c.setdefault('IdentityProvider', {})['hashed_password'] = passwd(" + repr(pw) + ")",
        "json.dump(c, open(p, 'w'), indent=2)",
        "print('パスワードを設定しました')",
    ])
    running = "curl -s -o /dev/null -w '%{{http_code}}' http://localhost:{}/ | grep -q '^[23]'".format(port)

    def wait_running(ctx):
        if ctx.dry:
            return
        r = ctx.run("for i in $(seq 1 30); do {} && exit 0; sleep 2; done; exit 1".format(running), quiet=True)
        if not r.ok:
            ctx.run("tail -n 20 ~/.jupyter/jupyter.log", user=user)
            raise StepFailed("Jupyter が起動しませんでした（上の jupyter.log を確認してください）")
        ctx.say("   Jupyter が起動しました（ポート {}）".format(port))

    return [
        Step("check", "課題5の値を確認", action=validate, note="ユーザー {} ／ ポート {}".format(user, port)),
        Step("user", "ユーザー {} がいるか確認".format(user), ["id " + q(user)], note="いなければ先に課題2を実行してください"),
        Step("pip", "Jupyter Notebook をインストール（pip install notebook）",
             ["pip install notebook"], user=user, skip_if="test -x {}".format(JUPYTER),
             note="数分かかります"),
        Step("password", "Jupyter のパスワードを設定",
             ["python3 -c {}".format(q(set_pw_py))], user=user,
             note="note の jupyter notebook password（2回打つ）の代わり"),
        Step("start", "Jupyter Notebook を起動（ポート {}）".format(port),
             ["cd; mkdir -p ~/.jupyter; setsid nohup {} notebook --ip='0.0.0.0'{} --no-browser > ~/.jupyter/jupyter.log 2>&1 < /dev/null &".format(JUPYTER, port_opt)],
             user=user, skip_if=running, action=wait_running,
             note="note の jupyter notebook --ip='0.0.0.0' & に、SSH を切っても止まらない設定を付けたもの"),
        Step("program", "ノートブック hello.ipynb を作って Python プログラムを実行",
             ["cd && printf '%s' {} > hello.ipynb".format(q(notebook_json(cfg.get("jupyter_program")))),
              # プログラムにエラーがあれば、ここで止まる（エラーの内容が画面に出る）
              "cd && {} nbconvert --to notebook --execute --inplace hello.ipynb".format(JUPYTER),
              "cd && python3 -c {}".format(q(SHOW_OUTPUTS))],
             user=user, note="問題文の「Jupyter ファイルを作成し、簡単な Python プログラムを実行しておくこと」"),
        Step("verify", "PC から Jupyter を開けるか確認", http=(url, "Jupyter"),
             link_label="提出するURL（Jupyter Notebook）", link_note="hello.ipynb を作って実行済み", link_creds=[("パスワード", pw, True)]),
    ]
