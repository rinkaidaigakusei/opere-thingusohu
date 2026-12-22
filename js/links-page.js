/**
 * links-page.js — 自動実行のあとの「リンク一覧（パスワード入り）」を、ブラウザの中だけで作る。
 *
 * CloudShell の自動実行（auto/run.py）が作る「リンク一覧.html」（auto/ses_auto/links.py）と同じ中身・同じ見た目。
 * 自動実行の各課題（auto/ses_auto/tasks/*.py）が ctx.link で出すリンクと、同じ順番・同じ名前にしてある。
 * ずれていないかは auto/test_auto.py が node でこのファイルを呼んで確かめる。
 *
 * 外部には何も送らない（作ったページは、このブラウザからダウンロードするだけ）。
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  // 自動実行で課題を実行する順番（auto/ses_auto/tasks/__init__.py の REGISTRY と同じ）
  const ORDER = ['lamp', 'userdir', 'basic', 'wordpress', 'jupyter'];
  // 課題の見出し（各 tasks/*.py の TITLE と同じ）
  const TITLES = {
    lamp: '課題1：LAMP環境（Apache・PHP・MySQL・phpMyAdmin）',
    userdir: '課題2：ユーザーディレクトリ（ユーザー作成・userdir.conf・公開ページ）',
    basic: '課題3：Basic認証（.htpasswd・httpd.conf・DirectoryIndex）',
    wordpress: '課題4：WordPress（データベース・展開・インストール・投稿）',
    jupyter: '課題5：Jupyter Notebook（インストール・パスワード・起動・プログラム実行）',
  };

  /** 記事の URL に使う名前（tasks/wordpress.py の ascii_slug と同じ：英数字とハイフンだけ） */
  function asciiSlug(title, fallback) {
    const s = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return s || fallback || 'post';
  }

  /** ページに表示されるはずの文字（tasks/userdir.py の _expect_text と同じ） */
  function expectText(content) {
    const lines = String(content || '').split(/\r?\n/);
    for (const line of lines) {
      if (line.indexOf('<?') >= 0) continue;
      const text = line.replace(/<[^>]+>/g, '').trim();
      if (text) return text;
    }
    return 'PHP Version';
  }

  /**
   * リンクの一覧を作る。
   * vars: 変数名 → 値（ツールの書き出しと同じ）、tasks: 実行した課題の type、host: パブリックDNS
   * 戻り値: [{ task, label, url, note, submit, creds: [[名前, 値, パスワードか]] }]
   */
  function build(vars, tasks, host) {
    const g = (name, def) => { const v = vars[name]; return (v === undefined || v === null || v === '') ? (def || '') : String(v); };
    const out = [];
    const add = (task, label, url, note, creds) => {
      if (!url || out.some((x) => x.url === url && x.task === task)) return;
      out.push({ task, label, url, note: note || '', submit: label.indexOf('提出') === 0, creds: creds || [] });
    };
    ORDER.filter((t) => tasks.indexOf(t) >= 0).forEach((type) => {
      const T = TITLES[type];
      if (type === 'lamp') {
        add(T, 'Apache（It works! のページ）', 'http://' + host + '/');
        add(T, '提出するURL（phpMyAdmin のログイン）', 'http://' + host + '/phpMyAdmin/', '',
          [['ユーザー名', 'root', false], ['パスワード', g('mysql_root_password'), true]]);
      } else if (type === 'userdir') {
        const user = g('linux_user');
        const shown = expectText(g('index_file_content'));
        add(T, '提出するURL（ユーザーディレクトリの公開ページ）', 'http://' + host + '/~' + user + '/', '「' + shown + '」が表示される',
          [['Linux ユーザー', user, false], ['パスワード', g('linux_password'), true]]);
        add(T, 'ファイル名まで入れたURL（スクリーンショット用）', 'http://' + host + '/~' + user + '/' + g('index_file_name'));
      } else if (type === 'basic') {
        const base = 'http://' + host + '/~' + g('basic_auth_owner') + '/' + g('basic_auth_dir') + '/';
        const creds = [['ID', g('basic_auth_id'), false], ['パスワード', g('basic_auth_password'), true]];
        add(T, '提出するURL（Basic認証をかけたフォルダ）', base, '開くと先に ID・パスワードを聞かれる（正しい動き）→ 入れると Forbidden（一覧が出ない）なら正しい', creds);
        add(T, '認証をかけたページ（secure.html）', base + 'secure.html', '', creds);
      } else if (type === 'wordpress') {
        const user = g('wordpress_user');
        const sub = g('wordpress_subdir');
        const url = 'http://' + host + '/~' + user + '/' + (sub ? sub + '/' : '') + 'wordpress';
        const title = g('wordpress_post_title');
        // 自動実行が付ける記事の URL は日付入り（…/index.php/2026/12/22/名前/）で、ブラウザからは日付が分からない。
        // ?name=名前 でも同じ記事が開く（WordPress が日付入りの URL に切り替える）
        add(T, '提出するURL（画像つきの記事）', url + '/?name=' + encodeURIComponent(asciiSlug(title, 'post-' + user)),
          '記事「' + title + '」', []);
        add(T, 'WordPress の管理画面（ログイン）', url + '/wp-login.php', '',
          [['ユーザー名', g('wordpress_login_user'), false], ['パスワード', g('wordpress_password'), true]]);
        add(T, 'WordPress のサイト（トップページ）', url + '/');
      } else if (type === 'jupyter') {
        add(T, '提出するURL（Jupyter Notebook）', 'http://' + host + ':' + g('jupyter_port', '8888') + '/', 'hello.ipynb を作って実行済み',
          [['パスワード', g('jupyter_password'), true]]);
      }
    });
    return out;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
  }

  /** ID・パスワードの行（links.py の cred_line と同じ） */
  function credLine(name, value, secret) {
    return '<div class="line cred"><span class="cname">' + esc(name) + '</span>' +
      '<input readonly type="' + (secret ? 'password' : 'text') + '" value="' + esc(value || '') + '" onclick="this.select()">' +
      '<button onclick="cp(this)">コピー</button>' + (secret ? '<button onclick="sw(this)">表示</button>' : '') + '</div>';
  }

  /** コピーボタン付きのページ（links.py の write_html と同じ中身） */
  function html(links, title) {
    const rows = [];
    let task = null;
    links.forEach((l) => {
      if (l.task !== task) { rows.push('<h2>' + esc(l.task) + '</h2>'); task = l.task; }
      const u = esc(l.url);
      rows.push('<div class="row' + (l.submit ? ' submit' : '') + '"><div class="label">' + (l.submit ? '★ ' : '') + esc(l.label) +
        (l.note ? '<span class="note">' + esc(l.note) + '</span>' : '') + '</div>' +
        '<div class="line"><input readonly value="' + u + '" onclick="this.select()">' +
        '<button onclick="cp(this)">コピー</button><a href="' + u + '" target="_blank" rel="noopener">開く</a></div>' +
        l.creds.map((c) => credLine(c[0], c[1], c[2])).join('') + '</div>');
    });
    return '<!DOCTYPE html>\n<html lang="ja"><head><meta charset="utf-8"><title>リンク一覧</title>\n<style>\n' +
      'body{font-family:"Yu Gothic UI","Meiryo",sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#222}\n' +
      'h1{font-size:20px} h2{font-size:16px;margin:22px 0 8px;border-left:4px solid #3a7bd5;padding-left:8px}\n' +
      '.row{margin:8px 0;padding:8px 10px;border:1px solid #ddd;border-radius:6px}\n' +
      '.row.submit{border-color:#e0a800;background:#fff8e1}\n' +
      '.label{font-weight:bold;margin-bottom:4px} .note{font-weight:normal;color:#666;margin-left:8px;font-size:13px}\n' +
      '.line{display:flex;gap:6px;align-items:center} .cred{margin-top:5px} .cname{width:110px;font-size:13px;color:#444} input{flex:1;font-family:Consolas,monospace;font-size:13px;padding:5px}\n' +
      'button,a{padding:5px 12px;font-size:13px;border:1px solid #3a7bd5;border-radius:4px;background:#fff;color:#3a7bd5;cursor:pointer;text-decoration:none}\n' +
      'button.done{background:#3a7bd5;color:#fff}\n' +
      '</style></head><body>\n' +
      '<h1>確認・提出用のリンク' + (title ? '（' + esc(title) + '）' : '') + '</h1>\n' +
      '<p>★ が提出するURL。「コピー」でURLをコピー、「開く」でブラウザで開きます。パスワードは ●●● で隠してあります（「コピー」は隠したままでも使えます。「表示」で見えます）。このページは自分の PC 用です。人に送らないでください。</p>\n' +
      rows.join('\n') + '\n' +
      '<script>\n' +
      "function sw(b){var i=b.parentNode.querySelector('input');var h=i.type==='password';i.type=h?'text':'password';b.textContent=h?'隠す':'表示'}\n" +
      "function cp(b){var i=b.parentNode.querySelector('input');i.select();\n" +
      " (navigator.clipboard?navigator.clipboard.writeText(i.value):Promise.reject()).catch(function(){var t=i.type;i.type='text';i.select();document.execCommand('copy');i.type=t});\n" +
      " b.textContent='コピーしました';b.className='done';setTimeout(function(){b.textContent='コピー';b.className=''},1500)}\n" +
      '</script></body></html>\n';
  }

  const LinksPage = { build, html, asciiSlug, expectText, ORDER, TITLES };
  SES.LinksPage = LinksPage;
  if (typeof module !== 'undefined' && module.exports) module.exports = LinksPage;
})(typeof window !== 'undefined' ? window : globalThis);
