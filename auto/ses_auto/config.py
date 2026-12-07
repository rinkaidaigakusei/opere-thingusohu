"""設定の読み込み。

ツール（ブラウザ）で書き出した ses-auto-config.json を読むか、無ければその場で質問する。
値は「変数名 → 値」の形（ツールの変数名と同じ。例: mysql_root_password, linux_user）。
"""
import getpass
import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class Config:
    host: str = ""              # パブリックDNS
    user: str = "ec2-user"      # SSH でログインするユーザー
    key_path: str = ""          # .pem の場所
    values: dict = field(default_factory=dict)   # ツールの変数名 → 値
    tasks: list = field(default_factory=list)    # 問題文にある課題 [{number, type, prefix}]
    auto_tasks: list = field(default_factory=list)  # ツールのチェックボックスで「やる」にした課題（type）
    title: str = ""

    def get(self, name, default=""):
        v = self.values.get(name)
        return default if v in (None, "") else str(v)

    def secrets(self):
        """ログに出さない値（パスワード類）"""
        return [str(v) for k, v in self.values.items() if v and "password" in k and len(str(v)) >= 3]


SSH_RE = re.compile(r'ssh\s+-i\s+("([^"]+)"|(\S+))\s+([A-Za-z0-9_.-]+)@([A-Za-z0-9.-]+)')


def parse_ssh_line(text):
    """AWS の「接続方法」の ssh の行から (鍵ファイル名, ユーザー, ホスト) を取り出す"""
    m = SSH_RE.search(text or "")
    if not m:
        return None
    return (m.group(2) or m.group(3), m.group(4), m.group(5))


def find_key(name):
    """鍵ファイル名から、よくある場所を探す（ダウンロード・デスクトップ・今のフォルダ）"""
    if not name:
        return ""
    p = Path(name)
    if p.is_file():
        return str(p.resolve())
    home = Path.home()
    dirs = [Path.cwd(), home / "Downloads", home / "Desktop", home / "OneDrive" / "Desktop", home / "Documents"]
    for d in dirs:
        q = d / p.name
        if q.is_file():
            return str(q)
    # Chrome が前回の保存先（ダウンロードの中のフォルダなど）に保存していることがあるので、3階層下まで探す（いちばん新しいもの）
    # （開けないフォルダ・つながっていないドライブへのリンクは飛ばす）
    found = []
    for d in dirs[1:]:
        base_depth = len(d.parts)
        for root, subdirs, files in os.walk(d, onerror=lambda e: None):
            if len(Path(root).parts) - base_depth >= 3:
                subdirs[:] = []
            if p.name in files:
                found.append(Path(root) / p.name)
    if found:
        return str(max(found, key=lambda q: q.stat().st_mtime))
    return ""


def find_latest_config(max_age_hours=24):
    """ツールで書き出した ses-auto-config*.json のうち、いちばん新しいものを探す（ダウンロードの中のフォルダも）。
    Chrome は同じ名前があると「ses-auto-config (1).json」のように番号を付けるので、それも対象。"""
    import time
    home = Path.home()
    found = []
    for d in [home / "Downloads", home / "Desktop", Path(__file__).resolve().parents[1]]:
        base_depth = len(d.parts)
        for root, subdirs, files in os.walk(d, onerror=lambda e: None):
            if len(Path(root).parts) - base_depth >= 3:
                subdirs[:] = []
            for f in files:
                if f.startswith("ses-auto-config") and f.endswith(".json"):
                    found.append(Path(root) / f)
    if not found:
        return None
    newest = max(found, key=lambda q: q.stat().st_mtime)
    if time.time() - newest.stat().st_mtime > max_age_hours * 3600:
        return None
    return str(newest)


def load(path=None):
    cfg = Config()
    if path:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        cfg.values = data.get("vars", {})
        cfg.tasks = data.get("tasks", [])
        cfg.auto_tasks = data.get("autoTasks", [])
        cfg.title = data.get("title", "")
        cfg.host = cfg.get("public_dns")
        parsed = parse_ssh_line(cfg.get("ssh_command"))
        if parsed:
            keyname, user, host = parsed
            cfg.user = user
            cfg.host = cfg.host or host
            cfg.key_path = find_key(keyname)
    return cfg


def ask_missing(cfg, need_values=()):
    """足りない値を質問する（パスワードは画面に表示しない）"""
    if not cfg.host:
        line = input("AWS の「接続方法」の ssh の行（または パブリックDNS）を貼ってください: ").strip()
        parsed = parse_ssh_line(line)
        if parsed:
            keyname, cfg.user, cfg.host = parsed
            cfg.key_path = cfg.key_path or find_key(keyname)
        else:
            cfg.host = line.replace("http://", "").strip("/ ")
    while not cfg.key_path or not os.path.isfile(cfg.key_path):
        p = input(".pem ファイルの場所を入れてください（エクスプローラーからドラッグ＆ドロップでもOK）: ").strip().strip('"')
        if os.path.isfile(p):
            cfg.key_path = p
        else:
            print("  ファイルが見つかりません。もう一度入れてください。")
    for name, label, secret in need_values:
        while not cfg.get(name):
            v = getpass.getpass(label + "（画面には表示されません）: ") if secret else input(label + ": ")
            cfg.values[name] = v.strip()
    return cfg
