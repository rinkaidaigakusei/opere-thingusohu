"""課題ごとの自動実行。新しい課題はここに追加する（type はツールの課題の種類と同じ名前）。"""
from . import basic, jupyter, lamp, userdir, wordpress

# type → モジュール（steps(cfg) と TITLE を持つ）。並び順＝実行する順番
REGISTRY = {
    "lamp": lamp,
    "userdir": userdir,
    "basic": basic,
    "wordpress": wordpress,   # 課題4（追加課題のWordPressはまだ）
    "jupyter": jupyter,
}
