"""Server Exam Support 自動実行。

使い方:
  python run.py                       … 質問に答えて課題1を実行
  python run.py ses-auto-config.json  … ツールで書き出した設定を使う
  python run.py --dry-run             … 実際には実行せず、実行するコマンドを表示するだけ
  python run.py --tasks lamp,userdir  … 実行する課題を選ぶ
  python3 run.py 設定.json --host DNS --key 鍵.pem --wait-ssh 180
                                      … CloudShell の一括コマンドから使う形（作ったばかりのサーバに、つながるまで待つ）
"""
import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ses_auto import config as C  # noqa: E402
from ses_auto.engine import Context, StepFailed, run_steps  # noqa: E402
from ses_auto import links  # noqa: E402
from ses_auto.remote import DryRunner, SshRunner  # noqa: E402
from ses_auto.tasks import REGISTRY  # noqa: E402

# 課題ごとに必要な値（ツールの変数名, 質問の文, パスワードか）
NEEDS = {
    "lamp": [("mysql_root_password", "MySQL の root に設定するパスワード", True)],
    "userdir": [
        ("linux_user", "課題2：作成する Linux ユーザー名", False),
        ("linux_password", "課題2：そのユーザーのパスワード", True),
        ("public_dir", "課題2：公開ディレクトリ名（例: www）", False),
        ("index_file_name", "課題2：作成するファイル名（例: index.php）", False),
        ("index_file_content", "課題2：ファイルの中身（1行。例: <?php phpinfo();?>）", False),
    ],
    "basic": [
        ("basic_auth_owner", "課題3：認証をかけるフォルダの持ち主（課題2のユーザー）", False),
        ("basic_auth_parent_dir", "課題3：親ディレクトリ（例: www）", False),
        ("basic_auth_dir", "課題3：認証をかけるフォルダ名（例: security）", False),
        ("basic_auth_id", "課題3：Basic認証の ID", False),
        ("basic_auth_password", "課題3：Basic認証のパスワード", True),
    ],
    "wordpress": [
        ("mysql_root_password", "MySQL の root パスワード", True),
        ("wordpress_user", "課題4：WordPress を置くユーザー", False),
        ("wordpress_db_name", "課題4：データベース名", False),
        ("wordpress_site_title", "課題4：サイトのタイトル", False),
        ("wordpress_login_user", "課題4：WordPress のログインユーザー名", False),
        ("wordpress_password", "課題4：WordPress のログインパスワード", True),
        ("wordpress_email", "課題4：メールアドレス", False),
        ("wordpress_post_title", "課題4：投稿のタイトル", False),
    ],
    "jupyter": [
        ("jupyter_user", "課題5：Jupyter を置くユーザー", False),
        ("jupyter_password", "課題5：Jupyter のログインパスワード", True),
    ],
}
LABELS = {"lamp": "課題1：LAMP環境", "userdir": "課題2：ユーザーディレクトリ", "basic": "課題3：Basic認証",
          "wordpress": "課題4：WordPress", "jupyter": "課題5：Jupyter Notebook"}


def choose_tasks(cfg, arg):
    """実行する課題を決める：--tasks ＞ ツールのチェックボックス（autoTasks）＞ その場で選ぶ"""
    if arg:
        return [t.strip() for t in arg.split(",") if t.strip()]
    if cfg.auto_tasks:
        return [t for t in REGISTRY if t in cfg.auto_tasks]
    keys = list(REGISTRY)
    print("実行する課題を選んでください（終わっている手順は自動で飛ばします）")
    for i, k in enumerate(keys, 1):
        print("  {} = {}".format(i, LABELS.get(k, k)))
    ans = input("番号をカンマ区切りで（例: 1,2）[Enter=全部]: ").strip()
    if not ans:
        return keys
    picked = []
    for x in re.split(r"[,\s、]+", ans):
        if x.isdigit() and 1 <= int(x) <= len(keys):
            picked.append(keys[int(x) - 1])
    return [k for k in keys if k in picked] or keys


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    ap = argparse.ArgumentParser(description="Server Exam Support 自動実行")
    ap.add_argument("config", nargs="?", help="ツールで書き出した ses-auto-config.json")
    ap.add_argument("--tasks", default="", help="実行する課題（カンマ区切り。lamp, userdir）。省略時はツールで選んだもの")
    ap.add_argument("--dry-run", action="store_true", help="実行せずにコマンドを表示するだけ")
    ap.add_argument("--host", default="", help="接続先（パブリックDNS）。設定ファイルの値より優先")
    ap.add_argument("--key", default="", help=".pem の場所。設定ファイルの ssh の行より優先")
    ap.add_argument("--wait-ssh", type=int, default=0, help="SSH がつながるまで最大この秒数待つ（作ったばかりのサーバ用）")
    args = ap.parse_args()

    # 設定ファイルを指定しなかったときは、ツールで書き出した最新のものを自動で探す
    if not args.config and not args.dry_run:
        latest = C.find_latest_config()
        if latest:
            info = C.load(latest)
            print("ツールで書き出した設定が見つかりました:")
            print("  ファイル: " + latest)
            print("  内容    : {}（接続先 {}）".format(info.title or "-", info.host or "未設定"))
            ans = input("この設定で実行しますか？ [Enter=はい / n=いいえ（その場で入力する）]: ").strip().lower()
            if ans not in ("n", "no", "いいえ"):
                args.config = latest
    cfg = C.load(args.config)
    if args.host:
        cfg.host = args.host
        cfg.values["public_dns"] = args.host
    if args.key:
        cfg.key_path = args.key
    task_types = list(REGISTRY) if (args.dry_run and not args.tasks and not cfg.auto_tasks) else choose_tasks(cfg, args.tasks)
    unknown = [t for t in task_types if t not in REGISTRY]
    if unknown:
        sys.exit("まだ自動化していない課題です: " + ", ".join(unknown))
    if not task_types:
        sys.exit("実行する課題が選ばれていません（ツールの「自動実行に渡す」欄でチェックを入れてください）")
    print("実行する課題: " + "、".join(LABELS.get(t, t) for t in task_types))
    needs = [n for t in task_types for n in NEEDS.get(t, [])]
    if args.dry_run:
        cfg.host = cfg.host or "ec2-198-51-100-10.compute-1.amazonaws.com"
        for name, _, _ in needs:
            cfg.values.setdefault(name, "(" + name + ")")
        runner = DryRunner()
    else:
        C.ask_missing(cfg, needs)
        print("\n{} に {} で接続します…".format(cfg.host, cfg.user))
        import time
        deadline = time.time() + max(0, args.wait_ssh)
        while True:
            try:
                runner = SshRunner(cfg.host, cfg.user, cfg.key_path)
                break
            except SystemExit:
                raise
            except Exception as e:  # noqa: BLE001
                if time.time() < deadline:
                    print("  まだつながりません（サーバの起動中）。10秒後にもう一度…", flush=True)
                    time.sleep(10)
                    continue
                last_error = e
                runner = None
                break
        if runner is None:
            e = last_error
            sys.exit("接続できませんでした: {}\n・インスタンスが「実行中」か\n・ssh の行（パブリックDNS）が今のものか\n・.pem がこのインスタンスのキーペアのものか\nを確認してください".format(e))

    ctx = Context(runner, cfg, log_dir=None if args.dry_run else Path(__file__).resolve().parent / "logs")
    if args.dry_run:
        ctx.say("【確認モード】実際には何も実行しません。実行するコマンドを表示します。")
    try:
        for t in task_types:
            mod = REGISTRY[t]
            run_steps(ctx, mod.TITLE, mod.steps(cfg))
        ctx.say("")
        ctx.say("🎉 すべて完了しました" if not args.dry_run else "（確認モード終了）")
        if not args.dry_run:
            links.finish(ctx, ctx.log_file.parent, cfg.title)
    except StepFailed as e:
        ctx.say("")
        ctx.say("⛔ 止まりました: {}".format(e))
        ctx.say("   原因を直してから、もう一度実行すると、終わっている手順は飛ばして続きから進みます。")
        if not args.dry_run:
            links.finish(ctx, ctx.log_file.parent, cfg.title)  # そこまでにできた分のリンク
        if ctx.log_file:
            ctx.say("   記録: {}".format(ctx.log_file))
        sys.exit(1)
    finally:
        runner.close()


if __name__ == "__main__":
    main()
