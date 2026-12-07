"""最後に出すリンク一覧（画面の一覧と、コピーボタン付きの リンク一覧.html）。

画面と記録ではパスワードを ●●●● にする。リンク一覧.html（自分の PC の logs フォルダ。GitHub には上げない）にはパスワードも書く（ユーザーの希望）。
"""
import html
import os
from pathlib import Path


def show(ctx):
    """画面（と記録）にリンクの一覧を出す"""
    if not ctx.links:
        return
    ctx.say("")
    ctx.say("=" * 60)
    ctx.say(" 確認・提出用のリンク（★ が提出するURL）")
    ctx.say("=" * 60)
    task = None
    for t, label, url, note, submit, creds in ctx.links:
        if t != task:
            ctx.say("")
            ctx.say("■ " + t)
            task = t
        ctx.say("  {}{}".format("★ " if submit else "・", label) + ("（{}）".format(note) if note else ""))
        ctx.say("    " + url)
        if creds:
            ctx.say("    " + " ／ ".join("{} {}".format(n, "（リンク一覧.html に記載）" if secret else v) for n, v, secret in creds))


def cred_line(name, value, secret):
    """ID・パスワードの行（パスワードは ●●● で隠しておき、「表示」で見える。コピーは隠したままでもできる）"""
    return ('<div class="line cred"><span class="cname">{n}</span>'
            '<input readonly type="{t}" value="{v}" onclick="this.select()">'
            '<button onclick="cp(this)">コピー</button>{show}</div>').format(
        n=html.escape(name), t="password" if secret else "text", v=html.escape(value or "", quote=True),
        show='<button onclick="sw(this)">表示</button>' if secret else "")


def write_html(ctx, folder, title=""):
    """コピーボタン付きのページを書き出して、そのパスを返す"""
    if not ctx.links:
        return None
    rows, task = [], None
    for t, label, url, note, submit, creds in ctx.links:
        if t != task:
            rows.append("<h2>{}</h2>".format(html.escape(t)))
            task = t
        u = html.escape(url, quote=True)
        rows.append(
            '<div class="row{sub}"><div class="label">{star}{label}{note}</div>'
            '<div class="line"><input readonly value="{u}" onclick="this.select()">'
            '<button onclick="cp(this)">コピー</button><a href="{u}" target="_blank" rel="noopener">開く</a></div>{creds}</div>'.format(
                sub=" submit" if submit else "", star="★ " if submit else "", label=html.escape(label),
                note='<span class="note">{}</span>'.format(html.escape(note)) if note else "", u=u, creds="".join(cred_line(n, v, secret) for n, v, secret in creds)))
    page = """<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>リンク一覧</title>
<style>
body{{font-family:"Yu Gothic UI","Meiryo",sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#222}}
h1{{font-size:20px}} h2{{font-size:16px;margin:22px 0 8px;border-left:4px solid #3a7bd5;padding-left:8px}}
.row{{margin:8px 0;padding:8px 10px;border:1px solid #ddd;border-radius:6px}}
.row.submit{{border-color:#e0a800;background:#fff8e1}}
.label{{font-weight:bold;margin-bottom:4px}} .note{{font-weight:normal;color:#666;margin-left:8px;font-size:13px}}
.line{{display:flex;gap:6px;align-items:center}} .cred{{margin-top:5px}} .cname{{width:110px;font-size:13px;color:#444}} input{{flex:1;font-family:Consolas,monospace;font-size:13px;padding:5px}}
button,a{{padding:5px 12px;font-size:13px;border:1px solid #3a7bd5;border-radius:4px;background:#fff;color:#3a7bd5;cursor:pointer;text-decoration:none}}
button.done{{background:#3a7bd5;color:#fff}}
</style></head><body>
<h1>確認・提出用のリンク{title}</h1>
<p>★ が提出するURL。「コピー」でURLをコピー、「開く」でブラウザで開きます。パスワードは ●●● で隠してあります（「コピー」は隠したままでも使えます。「表示」で見えます）。このページは自分の PC 用です。人に送らないでください。</p>
{rows}
<script>
function sw(b){{var i=b.parentNode.querySelector('input');var h=i.type==='password';i.type=h?'text':'password';b.textContent=h?'隠す':'表示'}}
function cp(b){{var i=b.parentNode.querySelector('input');i.select();
 (navigator.clipboard?navigator.clipboard.writeText(i.value):Promise.reject()).catch(function(){{var t=i.type;i.type='text';i.select();document.execCommand('copy');i.type=t}});
 b.textContent='コピーしました';b.className='done';setTimeout(function(){{b.textContent='コピー';b.className=''}},1500)}}
</script></body></html>
""".format(title=("（" + html.escape(title) + "）") if title else "", rows="\n".join(rows))
    Path(folder).mkdir(parents=True, exist_ok=True)
    path = Path(folder) / "リンク一覧.html"
    path.write_text(page, encoding="utf-8")
    return path


def finish(ctx, folder, title="", open_page=True):
    show(ctx)
    path = write_html(ctx, folder, title)
    if path:
        ctx.say("")
        ctx.say("   コピーボタン付きの一覧: " + str(path))
        if open_page and hasattr(os, "startfile"):
            try:
                os.startfile(str(path))  # ブラウザで開く
            except OSError:
                pass
