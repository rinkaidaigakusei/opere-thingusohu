/**
 * app.js — 画面遷移とイベント処理。
 * 流れ: 問題文入力 → 解析 → 解析結果の確認・修正 → 手順書を生成 → ステップ/一覧表示 → 完了チェック
 */
(function () {
  'use strict';
  const { Parser, VariableManager: VM, TemplateEngine: TE, StepView, ListView, Progress, Clipboard, UI, Memo, SaveStore } = window.SES;
  const e = UI.esc;

  const TEMPLATE_FILES = ['aws', 'lamp', 'user-directory', 'basic-auth', 'wordpress', 'jupyter', 'docker'];
  const UI_KEY = 'ses-ui';

  const state = {
    defs: null,
    templates: null,
    model: null,
    plan: null, // 確認画面用（編集のたびに再計算）
    finalPlan: null, // 「手順書を生成」で確定したもの
    prog: { done: {}, confirmations: {} },
    reviewed: false,
    dirty: false, // 生成後に値が変更された
    mode: 'bulk',
    view: 'step',
    current: 0,
    openSections: {},
    editingMemo: null,
    parsed: null, // 解析結果（保存・復元用）
    problemText: '',
    screen: 'input',
    restoring: false,
  };

  // ------------------------------------------------------------------
  // 保存・復元（このPCのブラウザに1つだけ。「新規」で消す）
  // ------------------------------------------------------------------
  let saveTimer = null;
  function persistNow() {
    clearTimeout(saveTimer);
    if (!state.model || !state.parsed || state.restoring) return;
    const edits = {};
    VM.allTasks(state.model).forEach((t) => {
      Object.keys(t.fields).forEach((k) => {
        const f = t.fields[k];
        if (f.edited) (edits[t.uid] = edits[t.uid] || {})[k] = f.value;
      });
    });
    const ok = SaveStore.save({
      parsed: state.parsed,
      problemText: state.problemText,
      edits,
      reviewed: state.reviewed,
      generated: !!state.finalPlan,
      screen: state.screen,
      current: state.current,
      autoSelected: state.autoSelected || {},
      autoExtras: state.autoExtras || {},
    });
    renderSaveStatus(ok);
  }
  function persistSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 300);
  }

  function renderSaveStatus(ok) {
    const el = document.getElementById('save-status');
    if (!el) return;
    if (!state.model) { el.textContent = ''; return; }
    const d = new Date();
    el.textContent = ok === false ? '⚠ 保存できませんでした' : '💾 自動保存 ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  /** 前回の続きを復元する */
  function restore() {
    const s = SaveStore.load();
    if (!s || !s.parsed) return false;
    try {
      state.restoring = true;
      state.parsed = s.parsed;
      state.problemText = s.problemText || '';
      state.model = VM.build(s.parsed, state.defs);
      Object.keys(s.edits || {}).forEach((uid) => {
        const task = VM.findTask(state.model, uid);
        if (!task) return;
        Object.keys(s.edits[uid]).forEach((k) => {
          if (task.fields[k]) { task.fields[k].value = s.edits[uid][k]; task.fields[k].edited = true; }
        });
      });
      state.prog = Progress.load(s.parsed.examKey);
      state.reviewed = !!s.reviewed;
      state.dirty = false;
      state.current = Number(s.current) || 0;
      state.autoSelected = s.autoSelected || {};
      state.autoExtras = s.autoExtras || {};
      recompute();
      state.finalPlan = s.generated ? state.plan : null;
      document.getElementById('problem-text').value = state.problemText;
      enableTabs();
      const screen = s.screen === 'procedure' || s.screen === 'progress' ? (state.finalPlan ? s.screen : 'review') : s.screen === 'review' ? 'review' : 'input';
      state.restoring = false;
      goto(screen);
      const t = new Date(s.savedAt);
      Clipboard.toast('前回の続きを開きました（' + (t.getMonth() + 1) + '/' + t.getDate() + ' ' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ' 保存）。最初からやるときは「新規」');
      renderSaveStatus(true);
      return true;
    } catch (err) {
      state.restoring = false;
      SaveStore.clear();
      return false;
    }
  }

  /** 新規：今の作業（値・完了チェック・相違の承認・メモ）を消して最初から */
  function startNew() {
    if (state.model && !window.confirm('今の作業（入力した値・パスワード・完了チェック・メモ）を消して、最初から始めますか？\nこの操作は元に戻せません。')) return;
    if (state.model) Progress.clear(state.model.examKey);
    SaveStore.clear();
    Memo.clearAll();
    Object.assign(state, { model: null, plan: null, finalPlan: null, parsed: null, problemText: '', prog: { done: {}, confirmations: {} }, reviewed: false, dirty: false, current: 0, openSections: {}, editingMemo: null, autoSelected: {}, autoExtras: {} });
    document.getElementById('problem-text').value = '';
    document.getElementById('review').innerHTML = '';
    document.getElementById('procedure').innerHTML = '';
    document.getElementById('progress').innerHTML = '';
    enableTabs();
    renderSaveStatus();
    goto('input');
    Clipboard.toast('新しく始めます');
  }

  /** このアプリが保存したものをすべて消す（他の試験の完了チェックや表示設定も含む） */
  function clearAllData() {
    if (!window.confirm('このPCに保存されている、このツールのデータをすべて消します（今の作業・すべての完了チェック・メモ・表示設定）。\nこの操作は元に戻せません。よろしいですか？')) return;
    SaveStore.clearAll();
    Memo.clearAll();
    window.location.reload();
  }

  window.addEventListener('pagehide', persistNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persistNow(); });

  // ------------------------------------------------------------------
  // 初期化
  // ------------------------------------------------------------------
  async function loadData() {
    const get = (p) => fetch(p, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); });
    state.defs = await get('data/tasks.json');
    const files = await Promise.all(TEMPLATE_FILES.map((n) => get('data/templates/' + n + '.json')));
    state.templates = TE.indexTemplates(files);
    // AIに文字起こしさせるためのプロンプト（data/ai-prompt.txt を編集すれば変えられる）
    try {
      const r = await fetch('data/ai-prompt.txt', { cache: 'no-cache' });
      if (r.ok) state.aiPrompt = (await r.text()).trim();
    } catch (err) { /* プロンプトが無くても他の機能は動く */ }
    const pre = document.getElementById('ai-prompt-text');
    if (pre) pre.textContent = state.aiPrompt || '（プロンプトを読み込めませんでした）';
  }

  function loadUiPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(UI_KEY) || '{}');
      if (p.mode === 'bulk' || p.mode === 'staged') state.mode = p.mode;
      if (p.view === 'step' || p.view === 'list') state.view = p.view;
    } catch (err) { /* ignore */ }
  }
  function saveUiPrefs() {
    try { localStorage.setItem(UI_KEY, JSON.stringify({ mode: state.mode, view: state.view })); } catch (err) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // 画面遷移
  // ------------------------------------------------------------------
  function goto(screen) {
    state.screen = screen;
    persistSoon();
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + screen));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.screen === screen));
    if (screen === 'review' && state.model) renderReview();
    if (screen === 'procedure') renderProcedure();
    if (screen === 'progress') renderProgress();
    renderMemo();
    window.scrollTo(0, 0);
  }

  function enableTabs() {
    const tab = (s) => document.querySelector('.tab[data-screen="' + s + '"]');
    tab('review').disabled = !state.model;
    tab('procedure').disabled = !state.finalPlan;
    tab('progress').disabled = !state.finalPlan;
  }

  // ------------------------------------------------------------------
  // 画面1 → 解析
  // ------------------------------------------------------------------
  function doParse() {
    const text = document.getElementById('problem-text').value;
    if (!text.trim()) { Clipboard.toast('問題文を貼り付けてください', 'warn'); return; }
    if (!state.defs) { Clipboard.toast('データを読み込めていません', 'warn'); return; }
    state.problemText = text;
    startModel(Parser.parse(text));
  }

  /**
   * 手入力モード：選んだ課題だけの空の設定画面を作る
   * quick=true（授業の課題・練習用）は確認画面を飛ばして、すぐ手順書を開く
   */
  function doManual(quick) {
    if (!state.defs) { Clipboard.toast('データを読み込めていません', 'warn'); return; }
    const checked = (type) => { const el = document.querySelector('[data-manual="' + type + '"]'); return el && el.checked; };
    const sel = [];
    ['lamp', 'userdir', 'basic', 'wordpress', 'jupyter'].forEach((t) => { if (checked(t)) sel.push({ type: t }); });
    const extra = Math.max(0, Math.min(5, Number(document.getElementById('manual-wp-extra').value) || 0));
    for (let i = 0; i < extra; i++) sel.push({ type: 'wordpress' });
    ['wpadmin_basic', 'docker_mysql', 'docker_other'].forEach((t) => { if (checked(t)) sel.push({ type: t }); });
    if (!sel.length) { Clipboard.toast('作業を1つ以上選んでください', 'warn'); return; }
    state.problemText = '';
    startModel(Parser.createManual(sel, state.defs), quick);
  }

  function startModel(parsed, quick) {
    // 別の作業が保存されていれば、上書きする前に確認
    const prev = SaveStore.load();
    if (prev && prev.parsed && prev.parsed.examKey !== parsed.examKey && state.model &&
      !window.confirm('今の作業の保存を、この新しい内容で上書きします。よろしいですか？\n（今の作業の値・パスワードは消えます。完了チェックは問題ごとに残ります）')) return;
    state.parsed = parsed;
    state.autoSelected = {}; // 新しい問題では、自動実行の課題は全部「やる」から
    state.autoExtras = {};   // 選んだ画像・Jupyter のプログラムも新しい問題ではリセット
    state.model = VM.build(parsed, state.defs);
    state.prog = Progress.load(parsed.examKey);
    state.finalPlan = null;
    state.reviewed = false;
    state.dirty = false;
    state.current = 0;
    recompute();
    if (quick) {
      // 確認画面を飛ばす（自分で選んだ作業なので、値は手順書のステップで入力する）
      state.reviewed = true;
      state.finalPlan = state.plan;
      state.view = 'step';
      saveUiPrefs();
      enableTabs();
      goto('procedure');
      Clipboard.toast('手順書を開きました。値は各ステップの「この手順で使う値」に入力できます');
      return;
    }
    renderReview();
    enableTabs();
    goto('review');
  }

  function recompute() {
    state.plan = TE.buildPlan(state.model, state.defs, state.templates, { confirmations: state.prog.confirmations });
    persistSoon();
  }

  // ------------------------------------------------------------------
  // 画面2：解析結果確認
  // ------------------------------------------------------------------
  function fieldRow(task, key) {
    const f = task.fields[key];
    const v = VM.get(state.model, task, key);
    const input = f.multiline
      ? '<textarea rows="3" data-action="edit" data-task="' + e(task.uid) + '" data-key="' + e(key) + '">' + e(v.value) + '</textarea>'
      : '<input type="text" spellcheck="false" autocomplete="off" data-action="edit" data-task="' + e(task.uid) + '" data-key="' + e(key) + '" value="' + e(v.value) + '" placeholder="（未入力）">';
    const src = [];
    if (f.hint) src.push('<span class="src">' + e(f.hint) + '</span>');
    // URLの欄は、パブリックDNSが入っていれば開けるリンクにする
    // （「学籍番号」や xxxxxx のような問題文の伏せ字が残っているURLはリンクにしない）
    if (/^https?:\/\/[\x21-\x7e]+$/.test(v.value) && !/publicDNS|x{6,}/i.test(v.value)) src.unshift('<a class="ext open-link" href="' + e(v.value) + '" target="_blank" rel="noopener noreferrer">開く</a>');
    const modeHint = state.model.practice ? f.practiceHint : f.examHint;
    if (modeHint) src.push('<span class="src var-hint">💡 ' + e(modeHint) + '</span>');
    if (f.source && !f.derived) src.push('<span class="src" title="問題文の該当箇所">問題文：「' + e(f.source) + '」</span>');
    if (v.note) src.push('<span class="note">' + e(v.note) + '</span>');
    return '<tr class="frow st-' + e(v.status) + '"><th>' + e(f.label) + (f.secret ? ' <span class="lock" title="パスワード：保存・送信しません">🔒</span>' : '') + '<div class="var">' + e(f.var) + '</div></th>' +
      '<td class="fval">' + input + '</td><td class="fst">' + UI.chip(v.status) + '</td>' +
      '<td class="fsrc">' + src.join('') + '</td>' +
      '<td class="fact">' + (f.edited ? '<button class="link" data-action="reset-field" data-task="' + e(task.uid) + '" data-key="' + e(key) + '">元に戻す</button>' : '') + '</td></tr>';
  }

  function fieldTable(task) {
    const keys = Object.keys(task.fields);
    if (!keys.length) return '<p class="muted">抽出する設定値がありません。</p>';
    return '<table class="ftable"><tbody>' + keys.map((k) => fieldRow(task, k)).join('') + '</tbody></table>';
  }

  function mismatchHtml(m) {
    let h = '<div class="mismatch' + (m.confirmed ? ' is-confirmed' : '') + '">';
    h += '<h4>' + e(m.title) + ' ' + (m.confirmed ? '<span class="chip chip-edited">確認済み</span>' : '<span class="chip chip-review">未確認</span>') + '</h4>';
    h += '<dl class="mm"><div><dt>1. note記事の元の内容</dt><dd>' + e(m.note) + '</dd></div>' +
      '<div><dt>2. 試験問題の指定</dt><dd>' + e(m.exam) + '</dd></div>' +
      '<div><dt>3. 相違点</dt><dd>' + e(m.diff) + '</dd></div>' +
      '<div><dt>4. 変更が必要か</dt><dd>' + e(m.needChange) + '</dd></div>' +
      '<div><dt>5. 確認状態</dt><dd>' + (m.confirmed ? (m.type === 'info' ? '確認済み' : '承認済み（手順書に反映）') : '未確認（' + (m.type === 'info' ? '手順書には未登録として表示' : 'noteの元の内容のまま') + '）') + '</dd></div></dl>';
    if (m.type === 'proposal') h += UI.diff(m.original, m.proposed);
    const label = m.type === 'info' ? '確認しました' : (m.type === 'proposal' ? 'この変更案を承認して反映' : '試験の値で置き換えることを承認');
    h += m.confirmed
      ? '<button class="btn" data-action="unconfirm" data-id="' + e(m.id) + '">承認を取り消す</button>'
      : '<button class="btn btn-primary" data-action="confirm" data-id="' + e(m.id) + '">' + e(label) + '</button>';
    h += '</div>';
    return h;
  }

  function renderReview() {
    const m = state.model;
    const sum = VM.summary(m);
    const scrollY = window.scrollY;
    let h = '<h2>解析結果の確認・修正</h2>';
    h += '<p class="lead">' + e(m.examTitle || '（タイトル不明）') + '</p>';
    h += '<div class="summary">' + ['extracted', 'edited', 'review', 'unset', 'na'].map((s) => UI.chip(s) + ' ' + sum[s]).join('　') + '</div>';
    h += m.manual
      ? '<p class="muted small">手入力モードです。各欄に値を入力してください（入力欄から離れると反映されます）。「未設定」の欄を含むコマンドはコピーできません。</p>'
      : '<p class="muted small">値は直接編集できます。「要確認」「未設定」の項目を中心に確認してください。問題文に書かれていない値は補完していません。</p>';
    m.warnings.forEach((w) => { h += '<div class="notice notice-warn">' + e(w) + '</div>'; });

    // 検出された課題
    h += '<div class="card"><h3>検出された課題</h3><div class="task-chips">';
    m.tasks.forEach((t) => {
      const def = state.defs.types[t.type] || {};
      h += '<span class="task-chip' + (def.unregistered ? ' unreg' : '') + '">課題' + t.number + '：' + e(t.typeName) + (t.isExtra ? '（追加）' : '') + (def.unregistered ? '<small>テンプレート未登録</small>' : '') + '</span>';
    });
    h += '</div></div>';

    // 受験者情報
    h += '<div class="card"><h3>' + e(state.defs.profile.name) + '</h3><p class="muted small">入力は任意です。入力するまで「学籍番号」を含む値は未設定・要確認のままになります。保存はしません。</p>' + fieldTable(m.profile) + '</div>';
    h += '<div class="card"><h3>サーバ基本情報</h3>' + fieldTable(m.server) + '</div>';

    m.tasks.forEach((t) => {
      const def = state.defs.types[t.type] || {};
      h += '<div class="card"><h3>課題' + t.number + '：' + e(t.typeName) + (t.isExtra ? '（追加）' : '') + ' <small class="muted">' + e(t.title) + (t.points ? '（' + e(t.points) + '）' : '') + '</small>' +
        (def.unregistered ? ' <span class="badge badge-warn">テンプレート未登録</span>' : '') + '</h3>';
      h += fieldTable(t);
      h += (t.rawText ? '<details class="rawtext"><summary>この課題の問題文</summary><pre>' + e(t.rawText) + '</pre></details>' : '') + '</div>';
    });

    // noteとの相違
    const mms = state.plan.mismatches;
    h += '<div class="card"><h3>noteと試験問題の相違 <small class="muted">' + mms.filter((x) => !x.confirmed).length + '件 未確認</small></h3>';
    h += mms.length ? mms.map(mismatchHtml).join('') : '<p class="muted">相違は見つかりませんでした。</p>';
    h += '</div>';

    // 生成
    h += '<div class="card generate"><label class="done-check"><input type="checkbox" id="reviewed"' + (state.reviewed ? ' checked' : '') + ' data-action="reviewed"> 抽出結果を確認しました</label>';
    if (state.finalPlan && state.dirty) h += '<div class="notice notice-warn">手順書の生成後に値が変更されています。反映するには再生成してください。</div>';
    h += '<button class="btn btn-primary btn-lg" data-action="generate"' + (state.reviewed ? '' : ' disabled') + '>' + (state.finalPlan ? '手順書を再生成' : '手順書を生成') + '</button></div>';

    document.getElementById('review').innerHTML = h;
    window.scrollTo(0, scrollY);
  }

  // ------------------------------------------------------------------
  // 画面3：手順書
  // ------------------------------------------------------------------
  function stepsOf(sec) { return TE.stepsForMode(sec, state.mode); }

  function flatSteps() {
    const flat = [];
    state.finalPlan.sections.forEach((sec) => stepsOf(sec).forEach((step) => flat.push({ step, section: sec })));
    return flat;
  }

  function isDoneFlat(x) { return Progress.isDone(x.step, x.section, state.prog); }

  function renderMini() {
    const flat = flatSteps();
    const done = flat.filter(isDoneFlat).length;
    const pct = flat.length ? Math.round((done / flat.length) * 100) : 0;
    document.getElementById('mini-bar').style.width = pct + '%';
    document.getElementById('mini-text').textContent = '進捗 ' + pct + '%（' + done + '/' + flat.length + '）';
  }

  function renderProcedure() {
    if (!state.finalPlan) return;
    persistSoon(); // 表示中のステップ位置も保存
    document.querySelectorAll('[data-action="set-view"]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
    document.querySelectorAll('[data-action="set-mode"]').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
    document.getElementById('mode-help').textContent = state.mode === 'bulk'
      ? '一括実行モード：noteの連結コマンド（&&）をそのまま表示します。1回のコピーで複数の処理を実行できますが、時間がかかることがあります。'
      : '段階実行モード：連結コマンドを作業単位に分けて表示します（順番はnoteと同じ）。少しずつ実行して確認できます。';

    renderConnBar();
    renderAutoPanel();
    const pending = state.finalPlan.mismatches.filter((m) => !m.confirmed);
    let banner = '';
    if (state.dirty) banner += '<div class="notice notice-warn">解析結果が変更されています。反映するには「解析結果確認」で手順書を再生成してください。</div>';
    if (pending.length) banner += '<div class="notice notice-warn">noteと試験問題の相違が ' + pending.length + ' 件 未確認です（該当箇所はnoteの元の内容のまま表示しています）。<button class="link" data-action="goto" data-screen="review">確認する</button></div>';
    document.getElementById('procedure-banner').innerHTML = banner;

    const container = document.getElementById('procedure');
    if (state.view === 'step') {
      const flat = flatSteps();
      if (state.current >= flat.length) state.current = Math.max(0, flat.length - 1);
      StepView.render(container, flat, state.current, { mode: state.mode, isDone: isDoneFlat, editingMemo: state.editingMemo });
    } else {
      ListView.render(container, state.finalPlan.sections, {
        mode: state.mode,
        stepsOf,
        status: (sec, steps) => Progress.sectionStatus(sec, steps, state.prog),
        isDone: (step, sec) => Progress.isDone(step, sec, state.prog),
        openSections: state.openSections,
      });
    }
    renderMini();
    renderMemoLinkState();
  }

  /**
   * 自動実行プログラム（auto/run.py）用の設定を書き出す。
   * 中身は「変数名 → 今の値」（パスワードを含む）。ファイルはこのPCにだけ保存される。
   */
  function buildAutoConfig() {
    const m = state.model;
    const vars = {};
    Object.keys(m.vars).forEach((name) => { vars[name] = VM.byVar(m, name).value; });
    // ツールで選んだ WordPress の画像と、Jupyter で実行するプログラム（空なら自動実行側で用意したものを使う）
    const ex = state.autoExtras || {};
    if (ex.wpImage) { vars.wordpress_image_b64 = ex.wpImage.b64; vars.wordpress_image_ext = 'jpg'; vars.wordpress_image_name = ex.wpImage.name; }
    if (ex.jupyterCode && ex.jupyterCode.trim()) vars.jupyter_program = ex.jupyterCode;
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      title: m.examTitle,
      tasks: m.tasks.map((t) => ({ number: t.number, type: t.type, prefix: t.prefix || null })),
      autoTasks: autoNeeds().selected,  // チェックボックスで「やる」にした課題
      vars,
    };
  }
  window.SES.buildAutoConfig = () => (state.model ? buildAutoConfig() : null);

  function exportAutoConfig() {
    if (!state.model) return;
    if (!window.confirm('自動実行用の設定ファイル（ses-auto-config.json）を書き出します。\nパスワードも入っているので、使い終わったら消してください。よろしいですか？')) return;
    const blob = new Blob([JSON.stringify(buildAutoConfig(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ses-auto-config.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    Clipboard.toast('書き出しました。「課題を自動実行」をダブルクリックすると、このファイルを自動で見つけて実行します');
  }

  /**
   * 自動実行が終わったあとの「リンク一覧（パスワード入り）」を、このブラウザの中だけで作ってダウンロードする。
   * 中身は CloudShell の「リンク一覧.html」と同じ（js/links-page.js）。外部には送らない。
   */
  /** リンク一覧に要る値のうち、まだ入っていないもの（ssh の行は「接続先」で入れるので除く） */
  function linksMissing(auto) {
    return auto.needs.filter((n) => n.var !== 'ssh_command' && !(VM.byVar(state.model, n.var) || {}).value);
  }

  function downloadLinksPage() {
    if (!state.model) return;
    const missing = linksMissing(autoNeeds());
    if (missing.length) { Clipboard.toast('未入力の値があります：' + missing.map((n) => n.label).join('・'), 'error'); return; }
    const cfg = buildAutoConfig();
    const dns = cfg.vars.public_dns;
    if (!dns || /publicDNS/.test(dns)) { Clipboard.toast('先に「接続先」に ssh の行を貼ってください', 'error'); return; }
    const links = window.SES.LinksPage.build(cfg.vars, cfg.autoTasks, dns);
    if (!links.length) { Clipboard.toast('自動実行する課題が選ばれていません', 'error'); return; }
    if (!window.confirm('リンク一覧（links.html）をダウンロードします。\nパスワードも入っているので、自分の PC だけで使い、人に送らないでください。よろしいですか？')) return;
    const blob = new Blob([window.SES.LinksPage.html(links, cfg.title)], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'links.html';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    Clipboard.toast('ダウンロードしました。links.html をダブルクリックで開いてください');
  }

  /** シェルの '…' で囲む */
  function shq(s) { return "'" + String(s == null ? '' : s).replace(/'/g, "'\\''") + "'"; }

  /** UTF-8 の文字列を base64 に（日本語を含む設定を、コマンドの中に1行で入れるため） */
  function b64utf8(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  /**
   * CloudShell に1回貼るだけで「インスタンスを作る → 課題を自動実行 → 提出用のリンクを表示」まで行うコマンド。
   * PC に Python も Claude も要らない（CloudShell には AWS のコマンド・git・Python が最初から入っている）。
   * 自動実行のプログラムは GitHub の公開リポジトリから取ってくる。設定（パスワードを含む）は
   * その人自身の CloudShell の ~/ses にだけ保存される。
   */
  const REPO_URL = 'https://github.com/rinkaidaigakusei/opere-thingusohu.git';
  function buildCloudShellCommand() {
    const m = state.model;
    const val = (name) => (VM.byVar(m, name) || {}).value || '';
    const cfg = buildAutoConfig();
    const name = val('server_name') || 'ses-server';
    const key = val('key_pair_name') || name;
    const lines = [
      '#!/bin/bash',
      '# Server Exam Support: CloudShell だけで「インスタンスを作る → 課題を自動実行」する',
      'NAME=' + shq(name) + '; KEY=' + shq(key) + '; TYPE=' + shq(val('instance_type') || 't2.small') +
        '; SIZE=' + shq(val('storage_gb') || '30') + '; PORTS=' + shq(val('ports_tcp') || '22 80 443 8888'),
      'set -e',
      'cd ~/ses',
      'echo "[1/4] サーバ $NAME を準備しています..."',
      'ID=$(aws ec2 describe-instances --filters "Name=tag:Name,Values=$NAME" "Name=instance-state-name,Values=pending,running" --query "Reservations[0].Instances[0].InstanceId" --output text)',
      'if [ "$ID" != "None" ] && [ -n "$ID" ]; then',
      '  echo "      $NAME はもう動いているので、これを使います（$ID）"',
      'else',
      '  AMI=$(aws ec2 describe-images --owners amazon --filters "Name=name,Values=al2023-ami-2023*-kernel-*-x86_64" "Name=state,Values=available" --query "sort_by(Images,&CreationDate)[-1].ImageId" --output text)',
      '  if aws ec2 describe-key-pairs --key-names "$KEY" >/dev/null 2>&1; then',
      '    echo "      キーペア $KEY はもうあります"',
      '  else',
      '    aws ec2 create-key-pair --key-name "$KEY" --key-type rsa --key-format pem --query KeyMaterial --output text > "$HOME/$KEY.pem"',
      '    chmod 400 "$HOME/$KEY.pem"',
      '    echo "      キーペア $KEY を作りました（$HOME/$KEY.pem）"',
      '  fi',
      '  # セキュリティグループ：あればそれを使う。探して見つからなくても「もうある（Duplicate）」と言われたら、名前で取り直して続ける',
      '  SG=$(aws ec2 describe-security-groups --filters "Name=group-name,Values=$KEY-sg" --query "SecurityGroups[0].GroupId" --output text 2>/dev/null || true)',
      '  if [ "$SG" = "None" ] || [ -z "$SG" ]; then',
      '    if SG=$(aws ec2 create-security-group --group-name "$KEY-sg" --description "Server Exam Support" --query GroupId --output text 2>"$HOME/ses/sg-error.txt"); then',
      '      echo "      セキュリティグループ $KEY-sg を作りました（$SG）"',
      '    else',
      '      SG=$(aws ec2 describe-security-groups --group-names "$KEY-sg" --query "SecurityGroups[0].GroupId" --output text 2>/dev/null || true)',
      '      if [ "$SG" = "None" ] || [ -z "$SG" ]; then',
      '        cat "$HOME/ses/sg-error.txt"',
      '        echo "✗ セキュリティグループ $KEY-sg を作れず、見つけることもできませんでした。EC2 →（左の一覧）セキュリティグループ で $KEY-sg を選び「アクション」→「セキュリティグループを削除」してから、もう一度貼ってください"',
      '        exit 1',
      '      fi',
      '      echo "      セキュリティグループ $KEY-sg はもうあるので、これを使います（$SG）"',
      '    fi',
      '  else',
      '    echo "      セキュリティグループ $KEY-sg はもうあるので、これを使います（$SG）"',
      '  fi',
      '  # ポートを開ける（もう開いているポートは「もうある」と言われるだけなので、気にせず進む）',
      '  for P in $PORTS; do aws ec2 authorize-security-group-ingress --group-id "$SG" --protocol tcp --port "$P" --cidr 0.0.0.0/0 >/dev/null 2>&1 || true; done',
      '  ID=$(aws ec2 run-instances --image-id "$AMI" --instance-type "$TYPE" --key-name "$KEY" --security-group-ids "$SG" --block-device-mappings "DeviceName=/dev/xvda,Ebs={VolumeSize=$SIZE,VolumeType=gp3}" --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME}]" --query "Instances[0].InstanceId" --output text)',
      '  echo "      インスタンス $NAME（$TYPE・$SIZE GB・ポート $PORTS）を作りました（$ID）"',
      'fi',
      'if [ ! -f "$HOME/$KEY.pem" ]; then',
      '  echo "✗ このサーバの鍵 $KEY.pem が CloudShell にありません。キーペアを CloudShell 以外で作った場合は、アクション→ファイルのアップロード で $KEY.pem を入れてから、もう一度貼ってください"',
      '  exit 1',
      'fi',
      'echo "      実行中になるまで待っています（1〜2分）..."',
      'aws ec2 wait instance-running --instance-ids "$ID"',
      'DNS=$(aws ec2 describe-instances --instance-ids "$ID" --query "Reservations[0].Instances[0].PublicDnsName" --output text)',
      'echo "      $DNS"',
      'echo "[2/4] 自動実行のプログラムを用意しています..."',
      'if [ -d app/.git ]; then git -C app pull -q; else git clone -q --depth 1 ' + REPO_URL + ' app; fi',
      'python3 -c "import paramiko" 2>/dev/null || python3 -m pip install --user -q paramiko',
      'echo "[3/4] 課題を自動実行します（全部で10〜15分くらい。止まって見えても、そのまま待ってください）"',
      'set +e',
      'python3 app/auto/run.py ses-auto-config.json --host "$DNS" --key "$HOME/$KEY.pem" --wait-ssh 240',
      'echo',
      'echo "[4/4] ツールの「接続先」に貼るとき・手で入るときは次の行を使います"',
      'echo "ssh -i \\"$KEY.pem\\" ec2-user@$DNS"',
      '# リンク一覧.html（パスワード入り）は CloudShell の中にできるので、ダウンロードしやすい名前でホームに置き、受け取り方を枠で囲んで出す',
      'if [ -f app/auto/logs/リンク一覧.html ]; then',
      '  cp app/auto/logs/リンク一覧.html "$HOME/links.html"',
      '  echo',
      '  echo "┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"',
      '  echo "┃ 📄 リンク一覧（★提出URL・ID・パスワード入り）の受け取り方"',
      '  echo "┃"',
      '  echo "┃ 【B】CloudShell からダウンロード"',
      '  echo "┃   1. CloudShell の右上「アクション」→「ファイルのダウンロード」"',
      '  echo "┃   2. ファイルのパスの欄に、次の1行をコピーして貼る → 「ダウンロード」"',
      '  echo "┃"',
      '  echo "links.html"',
      '  echo "┃"',
      '  echo "┃      （見つからないと出たら、代わりに $HOME/links.html を貼る）"',
      '  echo "┃   3. ダウンロードした links.html をダブルクリックで開く"',
      '  echo "┃"',
      '  echo "┃ 【A】ツールからダウンロード（CloudShell のダウンロードがうまくいかないとき）"',
      '  echo "┃   上の ssh -i … の行をツールの「接続先」に貼る →「📄 リンク一覧をダウンロード」"',
      '  echo "┃   （同じ一覧ができます。パスワードはツールに入れた値を使います）"',
      '  echo "┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"',
      'fi',
      'echo "（途中で止まったら、原因を直してから同じコマンドをもう一度貼ると、続きから進みます）"',
      'echo "（試験が終わったら rm -rf ~/ses ~/links.html で設定とリンク一覧（パスワード入り）を消してください）"',
    ];
    return 'mkdir -p ~/ses && cd ~/ses && echo ' + b64utf8(JSON.stringify(cfg)) + ' | base64 -d > ses-auto-config.json && chmod 600 ses-auto-config.json && cat > ses-run.sh <<\'SES_EOF\'\n' +
      lines.join('\n') + '\nSES_EOF\nbash ses-run.sh\n';
  }
  window.SES.buildCloudShellCommand = () => (state.model ? buildCloudShellCommand() : null);

  async function copyCloudShellCommand() {
    if (!state.model) return;
    if (!window.confirm('CloudShell 用の一括コマンドをコピーします。\nパスワードも入っているので、自分の AWS の CloudShell 以外には貼らないでください。よろしいですか？')) return;
    const ok = await Clipboard.copy(buildCloudShellCommand());
    Clipboard.toast(ok ? 'コピーしました。AWS の CloudShell に貼り付けて Enter を押してください' : 'コピーできませんでした', ok ? '' : 'error');
  }

  /**
   * 「自動実行に渡す」欄：自動実行プログラムに必要な値をここでまとめて入れて、1回で書き出す。
   * 必要な値は data/tasks.json の auto に書いてある（自動化できた課題が増えたら、そこに足す）。
   */
  function autoNeeds() {
    const a = state.defs.auto || { common: [], types: {} };
    // 自動化できている課題（同じ種類は1つにまとめる。並びは問題文の順）
    const targets = [];
    state.model.tasks.forEach((t) => {
      if (a.types[t.type] && !targets.some((x) => x.type === t.type)) targets.push({ type: t.type, number: t.number, name: a.types[t.type].name });
    });
    // チェックボックスで「やる」にした課題（最初は全部やる）
    const sel = state.autoSelected || {};
    const selected = targets.filter((t) => sel[t.type] !== false).map((t) => t.type);
    const needs = [];
    const seen = {};
    (a.common || []).concat(...selected.map((type) => a.types[type].needs || [])).forEach((n) => {
      if (!seen[n.var]) { seen[n.var] = true; needs.push(n); }
    });
    return { targets, selected, needs };
  }

  function renderAutoPanel() {
    const box = document.getElementById('auto-panel');
    if (!box) return;
    const { targets, selected, needs } = autoNeeds();
    if (!targets.length) { box.innerHTML = ''; return; }
    // やる／やらないのチェックボックス
    const checks = targets.map((t) => '<label class="auto-check"><input type="checkbox" data-action="auto-select" data-type="' + e(t.type) + '"' +
      (selected.indexOf(t.type) >= 0 ? ' checked' : '') + '> 課題' + t.number + '：' + e(t.name.replace(/^課題\d+：/, '')) + '</label>').join('');
    let ready = selected.length > 0;
    let readyCS = selected.length > 0;  // CloudShell で全部やるときは ssh の行は要らない（その場でサーバを作るため）
    let tokenLeft = false;
    let emailLeft = false;
    let rows = '';
    needs.forEach((n) => {
      const ref = state.model.vars[n.var];
      const v = VM.byVar(state.model, n.var) || { value: '', status: 'unset' };
      // 問題文の伏せ字（学籍番号・9425XXX など）が残っていたら、そのままでは渡せない
      const hasToken = /学籍番号|publicDNS|学校の自分のメールアドレス|X{3,}/.test(v.value || '');
      const hasXXX = /X{3,}/.test(v.value || '');
      if (/学籍番号/.test(v.value || '')) tokenLeft = true;
      if (/学校の自分のメールアドレス/.test(v.value || '')) emailLeft = true;
      const ok = !!v.value && !hasToken;
      if (!ok) ready = false;
      if (!ok && n.var !== 'ssh_command') readyCS = false;
      // ssh の行は「接続先」と同じ欄（貼るとパブリックDNSも自動で入る）
      const dataVar = n.var === 'ssh_command' ? 'public_dns' : n.var;
      const multiline = ref && ref.task.fields[ref.key].multiline;
      const input = multiline
        ? '<textarea rows="2" spellcheck="false" data-action="edit-var" data-var="' + e(dataVar) + '" data-step="auto" placeholder="（未入力）">' + e(v.value) + '</textarea>'
        : '<input type="text" spellcheck="false" autocomplete="off" data-action="edit-var" data-var="' + e(dataVar) + '" data-step="auto" value="' + e(v.value) + '" placeholder="（未入力）">';
      rows += '<label class="var-row st-' + (ok ? 'extracted' : hasToken ? 'review' : 'unset') + '"><span class="var-label">' + e(n.label) + '<small>' + e(n.var) + '</small></span>' +
        '<span class="var-input">' + input + (hasXXX ? '<small class="var-hint">💡 「XXX」は問題文の例です。自分の学籍番号などに書き直してください</small>'
          : hasToken ? '<small class="var-hint">💡 問題文の「学籍番号」などが残っています。下の欄に入れると置き換わります</small>' : '') + '</span>' +
        UI.chip(ok ? 'extracted' : hasToken ? 'review' : 'unset') + '</label>';
    });
    [[tokenLeft, 'student_id', '学籍番号'], [emailLeft, 'email_address', '学校のメールアドレス']].forEach(([need, key, label]) => {
      if (!need) return;
      const pv = VM.get(state.model, state.model.profile, key);
      rows += '<label class="var-row st-unset"><span class="var-label">' + label + '<small>' + key + '</small></span><span class="var-input"><input type="text" data-action="edit-var" data-var="' + key + '" data-step="auto" value="' + e(pv.value) + '" placeholder="（未入力）"></span>' + UI.chip(pv.value ? 'edited' : 'unset') + '</label>';
    });
    box.innerHTML = '<details class="auto-panel"' + (state.autoPanelOpen === false ? '' : ' open') + '><summary>🤖 自動実行に渡す <span class="muted small">（' + selected.length + '/' + targets.length + ' 課題を実行）</span></summary>' +
      '<p class="muted small">自動で実行する課題にチェックを入れ、必要な値をまとめて入れて「自動実行に渡す」を押すと、設定ファイルが書き出されます。そのあと「課題を自動実行」をダブルクリックすれば、ファイルを自動で見つけて、チェックした課題だけを実行します。値はこのツールと書き出したファイルに記録として残ります。</p>' +
      '<div class="auto-checks">' + checks + '</div>' + autoExtrasHtml(selected) +
      (needs.length ? '<div class="var-editor">' + rows + '</div>' : '') +
      '<div class="auto-actions"><button class="btn btn-primary" data-action="export-auto"' + (ready ? '' : ' disabled') + '>🤖 自動実行に渡す（書き出す）</button>' +
      '<span class="muted small">' + (!selected.length ? '課題を1つ以上選んでください' : ready ? '準備OK' : '未入力の値があります') + '</span></div>' +
      '<div class="auto-cloudshell"><strong>☁ PC に何も入れずにやる（CloudShell で全部）</strong>' +
      '<p class="muted small">AWS の CloudShell に1回貼るだけで、<b>インスタンスの作成 → チェックした課題の自動実行 → 提出用リンクの表示</b>まで進みます。Python・Claude・.pem のダウンロードは要りません（ssh の行も空のままでOK）。サーバ名・キーペア名などは問題文の値を使います。</p>' +
      '<button class="btn btn-primary" data-action="copy-cloudshell"' + (readyCS ? '' : ' disabled') + '>☁ CloudShell 用の一括コマンドをコピー</button> ' +
      '<span class="muted small">' + (readyCS ? 'コピー → AWS の CloudShell に貼って Enter' : '未入力の値があります') + '</span></div></details>';
  }

  /** 「自動実行に渡す」欄の、WordPress の画像と Jupyter のプログラムの欄 */
  const DEFAULT_JUPYTER = 'print("Hello, Jupyter!")\ntotal = sum(range(1, 11))\nprint("1から10までの合計:", total)';
  function autoExtrasHtml(selected) {
    const ex = state.autoExtras || {};
    let h = '';
    if (selected.indexOf('wordpress') >= 0) {
      const img = ex.wpImage;
      h += '<div class="auto-extra"><span class="var-label">課題4：記事に載せる画像<small>任意</small></span><div>' +
        (img ? '<img class="auto-thumb" src="data:image/jpeg;base64,' + img.b64 + '" alt=""> <span class="small">' + e(img.name) + '（' + img.w + '×' + img.h + '・約 ' + Math.round(img.b64.length * 3 / 4 / 1024) + ' KB）</span> ' +
          '<button class="btn small-btn" data-action="auto-image-clear">選び直す／やめる</button>'
          : '<input type="file" accept="image/*" data-action="auto-image"> <span class="muted small">選ばなければ、単色の画像を自動で作って載せます</span>') +
        '<div class="muted small">大きい画像は、自動で横幅 800px までに縮めて JPEG にします（問題文の「容量制限に注意」対策）</div></div></div>';
    }
    if (selected.indexOf('jupyter') >= 0) {
      h += '<div class="auto-extra"><span class="var-label">課題5：Jupyter で実行するプログラム<small>任意・Python</small></span><div>' +
        '<textarea rows="4" spellcheck="false" data-action="auto-jupyter-code" placeholder="' + e(DEFAULT_JUPYTER) + '">' + e(ex.jupyterCode || '') + '</textarea>' +
        '<div class="muted small">空のままなら、薄い字のプログラムを実行します。エラーになるプログラムだと、自動実行はそこで止まります</div></div></div>';
    }
    return h;
  }

  /** 選んだ画像を、横幅 800px までの JPEG に縮めて覚える */
  function loadAutoImage(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const im = new Image();
      im.onload = () => {
        const scale = Math.min(1, 800 / Math.max(im.width, im.height));
        const w = Math.max(1, Math.round(im.width * scale)), h = Math.max(1, Math.round(im.height * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const g = cv.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);  // 透明な部分は白に
        g.drawImage(im, 0, 0, w, h);
        const b64 = cv.toDataURL('image/jpeg', 0.85).split(',')[1];
        state.autoExtras = Object.assign({}, state.autoExtras, { wpImage: { name: file.name, w, h, b64 } });
        persistSoon();
        renderAutoPanel();
        Clipboard.toast('画像を選びました（約 ' + Math.round(b64.length * 3 / 4 / 1024) + ' KB）');
      };
      im.onerror = () => Clipboard.toast('画像として読み込めませんでした', 'error');
      im.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /** 接続先（パブリックDNS）の入力欄。入れると手順書の publicDNS がすべて置き換わる */
  function renderConnBar() {
    const m = state.model;
    const dns = VM.get(m, m.server, 'public_dns').value;
    const chmod = VM.get(m, m.server, 'ssh_chmod').value;
    const ssh = VM.get(m, m.server, 'ssh_command').value;
    let h = '<label class="conn-row"><span class="conn-label">接続先（パブリックDNS）</span>' +
      '<input type="text" spellcheck="false" autocomplete="off" data-action="edit-var" data-var="public_dns" data-step="conn" value="' + e(dns) + '" ' +
      'placeholder="AWSの「接続方法」の ssh コマンド（またはターミナルの出力）をそのまま貼り付け"></label>';
    if (dns) {
      const root = 'http://' + dns + '/';
      h += '<div class="conn-info">' + UI.linkify(root) + ' <span class="muted small">← 手順書の「publicDNS」はすべてこのアドレスに置き換わっています</span>' + UI.copyBtn(root, true, 'URLをコピー') + '</div>';
    } else {
      h += '<div class="conn-info muted small">入力すると、Apacheの確認（It works!）・phpMyAdmin・各課題の投稿URLなどが実際のアドレスのリンクになります。</div>';
    }
    if (chmod || ssh) {
      h += '<div class="conn-cmds">';
      if (chmod) h += '<div class="cmd-row"><pre><code>' + e(chmod) + '</code></pre>' + UI.copyBtn(chmod, true) + '</div>';
      if (ssh) h += '<div class="cmd-row"><pre><code>' + e(ssh) + '</code></pre>' + UI.copyBtn(ssh, true) + '</div>';
      h += '<p class="muted small">貼り付けたAWSの接続コマンド（再接続用）</p></div>';
    }
    document.getElementById('conn-bar').innerHTML = h;
  }

  // ------------------------------------------------------------------
  // 画面4：進捗
  // ------------------------------------------------------------------
  function renderProgress() {
    if (!state.finalPlan) return;
    const flat = flatSteps();
    const done = flat.filter(isDoneFlat).length;
    const pct = flat.length ? Math.round((done / flat.length) * 100) : 0;
    let h = '<h2>進捗確認</h2><p class="muted small">表示中の実行方式（' + (state.mode === 'bulk' ? '一括実行' : '段階実行') + '）のステップで集計しています。進捗はこのブラウザに保存されます（パスワード等の値は保存しません）。</p>';
    h += '<div class="card"><div class="big-progress"><div class="bar"><span style="width:' + pct + '%"></span></div><strong>' + pct + '%</strong> <span class="muted">' + done + ' / ' + flat.length + ' ステップ完了</span></div></div>';
    h += '<div class="card"><h3>課題ごとの進捗</h3><table class="ptable"><tbody>';
    state.finalPlan.sections.forEach((sec) => {
      const st = Progress.sectionStatus(sec, stepsOf(sec), state.prog);
      const p = st.total ? Math.round((st.done / st.total) * 100) : 0;
      h += '<tr><th>' + e(sec.name) + (sec.unregistered ? ' <span class="badge badge-warn">未登録</span>' : '') + '</th><td><span class="st st-' + st.status + '">' + st.label + '</span></td>' +
        '<td class="pbar"><div class="bar"><span style="width:' + p + '%"></span></div></td><td>' + st.done + '/' + st.total + '</td></tr>';
    });
    h += '</tbody></table></div>';
    const undone = flat.map((x, i) => Object.assign({ i }, x)).filter((x) => !isDoneFlat(x));
    h += '<div class="card"><h3>未完了の作業（' + undone.length + '）</h3>';
    h += undone.length ? '<ul class="undone">' + undone.map((x) => '<li><button class="link" data-action="jump" data-index="' + x.i + '">' + e(x.section.name) + ' ／ ' + e(x.step.title) + '</button></li>').join('') + '</ul>' : '<p>すべて完了しました。</p>';
    h += '</div>';
    h += '<button class="btn btn-danger" data-action="reset-progress">この試験の進捗をリセット</button>';
    document.getElementById('progress').innerHTML = h;
  }

  // ------------------------------------------------------------------
  // 逐次メモ
  // ------------------------------------------------------------------
  /** 手順書画面で表示中のステップ（メモの紐づけ先） */
  function currentStepInfo() {
    if (!state.finalPlan || !document.getElementById('screen-procedure').classList.contains('active') || state.view !== 'step') return null;
    const x = flatSteps()[state.current];
    return x ? { uid: x.step.uid, label: x.section.name + ' ／ ' + x.step.title } : null;
  }

  function stepInfoByUid(uid) {
    if (!state.finalPlan) return null;
    for (const sec of state.finalPlan.sections) {
      const st = sec.steps.find((s) => s.uid === uid);
      if (st) return { uid, label: sec.name + ' ／ ' + st.title };
    }
    return null;
  }

  function renderMemo() {
    const list = Memo.all();
    document.getElementById('memo-count').textContent = list.length;
    const panel = document.getElementById('memo-panel');
    if (panel.hidden) return;
    const cur = currentStepInfo();
    const link = document.getElementById('memo-link');
    link.disabled = !cur;
    link.parentElement.title = cur ? cur.label : '手順書のステップ表示を開いているときに紐づけできます';
    document.getElementById('memo-list').innerHTML = list.length
      ? list.map((m) => UI.memoItem(m, state.editingMemo, true)).join('')
      : '<li class="muted small">まだメモはありません。</li>';
    const ul = document.getElementById('memo-list');
    ul.scrollTop = ul.scrollHeight;
  }

  /** ステップを移動したときは、パネルの「紐づけ先」だけ更新（入力中の文字は消さない） */
  function renderMemoLinkState() {
    const cur = currentStepInfo();
    const link = document.getElementById('memo-link');
    if (!link) return;
      const auto = autoNeeds();
      if (auto.selected.length) {
        const missing = linksMissing(auto);
        h += '<div class="conn-links"><button class="btn btn-primary" data-action="download-links"' + (missing.length ? ' disabled' : '') + '>📄 リンク一覧をダウンロード</button> ' +
          '<span class="muted small">' + (missing.length
            ? '「🤖 自動実行に渡す」に未入力の値があります（' + e(missing.slice(0, 3).map((n) => n.label).join('・')) + (missing.length > 3 ? ' など ' + missing.length + ' 個' : '') + '）'
            : '自動実行（☁ CloudShell 一括・🤖）が終わったら押すと、★提出URL・ID・パスワード入りの links.html ができます（' +
              auto.selected.length + ' 課題分。このブラウザの中だけで作り、どこにも送りません）') + '</span></div>';
      }
    link.disabled = !cur;
    link.parentElement.title = cur ? cur.label : '手順書のステップ表示を開いているときに紐づけできます';
  }

  function refreshAfterMemo() {
    renderMemo();
    if (document.getElementById('screen-procedure').classList.contains('active') && state.view === 'step') renderProcedure();
  }

  function addMemoFromPanel() {
    const ta = document.getElementById('memo-input');
    const step = document.getElementById('memo-link').checked ? currentStepInfo() : null;
    if (Memo.add(ta.value, step)) { ta.value = ''; refreshAfterMemo(); Clipboard.toast('メモを追加しました'); }
  }

  function addMemoForStep(uid) {
    const ta = document.querySelector('.memo-input[data-memo-step="' + uid + '"]');
    if (ta && Memo.add(ta.value, stepInfoByUid(uid))) { refreshAfterMemo(); Clipboard.toast('メモを追加しました'); }
  }

  // ------------------------------------------------------------------
  // 手順書からその場で値を入力 → 手順書を即時更新
  // ------------------------------------------------------------------
  let varTimer = null;
  function applyVarEdit(input) {
    const ref = state.model && state.model.vars[input.dataset.var];
    if (!ref) return;
    VM.set(state.model, ref.task, ref.key, input.value);
    recompute();
    state.finalPlan = state.plan; // 手順書の画面で入力した値は、その場で確定として反映
    const sel = { v: input.dataset.var, s: input.dataset.step, pos: input.selectionStart, text: input.value };
    rememberOpenSections();
    const y = window.scrollY;
    renderProcedure();
    window.scrollTo(0, y);
    const again = document.querySelector('[data-action="edit-var"][data-var="' + sel.v + '"][data-step="' + sel.s + '"]');
    if (again) {
      // 接続コマンドの入力途中（まだDNSが取り出せない）でも、打った文字は消さない
      if (!again.value && sel.text) again.value = sel.text;
      again.focus();
      try { again.setSelectionRange(sel.pos, sel.pos); } catch (err) { /* ignore */ }
    }
  }

  // 「自動実行に渡す」欄の開閉を覚えておく（再描画で勝手に開かないように）
  document.addEventListener('toggle', (ev) => {
    if (ev.target.classList && ev.target.classList.contains('auto-panel')) state.autoPanelOpen = ev.target.open;
  }, true);

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset && t.dataset.action === 'auto-jupyter-code') {
      state.autoExtras = Object.assign({}, state.autoExtras, { jupyterCode: t.value });
      persistSoon();
      return;
    }
    if (!t.dataset || t.dataset.action !== 'edit-var') return;
    clearTimeout(varTimer);
    varTimer = setTimeout(() => applyVarEdit(t), 350);
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey)) return;
    const t = ev.target;
    if (t.id === 'memo-input') { ev.preventDefault(); addMemoFromPanel(); }
    else if (t.dataset && t.dataset.memoStep) { ev.preventDefault(); addMemoForStep(t.dataset.memoStep); }
    else if (t.classList && t.classList.contains('memo-edit')) { ev.preventDefault(); Memo.update(t.dataset.id, t.value); state.editingMemo = null; refreshAfterMemo(); }
  });

  // ------------------------------------------------------------------
  // イベント
  // ------------------------------------------------------------------
  function onEdit(target) {
    const task = VM.findTask(state.model, target.dataset.task);
    VM.set(state.model, task, target.dataset.key, target.value);
    if (state.finalPlan) state.dirty = true;
    recompute();
    renderReview();
  }

  document.addEventListener('change', (ev) => {
    const t = ev.target;
    const a = t.dataset && t.dataset.action;
    if (a === 'edit') onEdit(t);
    else if (a === 'auto-image') loadAutoImage(t.files && t.files[0]);
    else if (a === 'auto-select') {
      // 自動実行で「やる／やらない」
      state.autoSelected = Object.assign({}, state.autoSelected, { [t.dataset.type]: t.checked });
      persistSoon();
      renderAutoPanel();
    }
    else if (a === 'reviewed') {
      state.reviewed = t.checked;
      const btn = document.querySelector('[data-action="generate"]');
      if (btn) btn.disabled = !t.checked;
    } else if (a === 'toggle-step') {
      state.prog.done[t.dataset.uid] = t.checked;
      Progress.save(state.model.examKey, state.prog);
      if (state.view === 'step' && t.checked) {
        // 完了したら次のステップへ
        const flat = flatSteps();
        if (state.current < flat.length - 1 && flat[state.current].step.uid === t.dataset.uid) state.current++;
      }
      rememberOpenSections();
      renderProcedure();
    } else if (t.id === 'sample-select' && t.value) {
      document.getElementById('problem-text').value = window.SES.Fixtures[t.value];
      t.value = '';
    }
  });

  function rememberOpenSections() {
    document.querySelectorAll('.list-sec').forEach((d) => { state.openSections[d.dataset.sec] = d.open; });
  }

  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('[data-action]');
    if (!t || t.disabled) return;
    const a = t.dataset.action;
    if (['edit', 'reviewed', 'toggle-step'].indexOf(a) >= 0) return;
    switch (a) {
      case 'goto': goto(t.dataset.screen); break;
      case 'parse': doParse(); break;
      case 'new-session': startNew(); break;
      case 'export-auto': exportAutoConfig(); break;
      case 'copy-cloudshell': copyCloudShellCommand(); break;
      case 'auto-image-clear': state.autoExtras = Object.assign({}, state.autoExtras, { wpImage: null }); persistSoon(); renderAutoPanel(); break;
      case 'clear-all-data': clearAllData(); break;
      case 'manual': doManual(false); break;
      case 'quick': doManual(true); break;
      case 'copy-ai-prompt': {
        if (!state.aiPrompt) { Clipboard.toast('プロンプトを読み込めていません', 'warn'); break; }
        const ok = await Clipboard.copy(state.aiPrompt);
        Clipboard.toast(ok ? 'プロンプトをコピーしました。AIに問題の画像と一緒に貼り付けてください' : 'コピーできませんでした', ok ? '' : 'warn');
        if (ok) { t.classList.add('copied'); t.textContent = 'コピーしました ✓'; setTimeout(() => { t.classList.remove('copied'); t.textContent = 'AI用プロンプトをコピー'; }, 1800); }
        break;
      }
      case 'toggle-memo': {
        const p = document.getElementById('memo-panel');
        p.hidden = !p.hidden;
        document.body.classList.toggle('memo-open', !p.hidden);
        renderMemo();
        if (!p.hidden) document.getElementById('memo-input').focus();
        break;
      }
      case 'memo-add': addMemoFromPanel(); break;
      case 'memo-add-step': addMemoForStep(t.dataset.uid); break;
      case 'memo-edit': state.editingMemo = t.dataset.id; refreshAfterMemo(); break;
      case 'memo-cancel': state.editingMemo = null; refreshAfterMemo(); break;
      case 'memo-save': {
        const ta = t.closest('.memo-item').querySelector('.memo-edit');
        Memo.update(t.dataset.id, ta.value);
        state.editingMemo = null;
        refreshAfterMemo();
        break;
      }
      case 'memo-delete':
        if (window.confirm('このメモを削除しますか？')) { Memo.remove(t.dataset.id); refreshAfterMemo(); }
        break;
      case 'memo-clear':
        if (Memo.all().length && window.confirm('メモをすべて削除します。よろしいですか？')) { Memo.clearAll(); refreshAfterMemo(); }
        break;
      case 'memo-copy-all': {
        const ok = await Clipboard.copy(Memo.asText());
        Clipboard.toast(ok ? 'メモをすべてコピーしました' : 'コピーできませんでした', ok ? '' : 'warn');
        break;
      }
      case 'memo-jump': {
      renderConnBar();  // 「📄 リンク一覧をダウンロード」の対象の課題も変わる
        const idx = state.finalPlan ? flatSteps().findIndex((x) => x.step.uid === t.dataset.uid) : -1;
        if (idx < 0) { Clipboard.toast('現在の表示モードにはこのステップがありません', 'warn'); break; }
        state.current = idx; state.view = 'step'; saveUiPrefs(); goto('procedure');
        break;
      }
      case 'clear-input':
        document.getElementById('problem-text').value = '';
        break;
      case 'copy': {
        const ok = await Clipboard.copy(t.dataset.copy);
        Clipboard.toast(ok ? 'コピーしました' : 'コピーできませんでした', ok ? '' : 'warn');
        if (ok) { t.classList.add('copied'); setTimeout(() => t.classList.remove('copied'), 1200); }
        break;
      }
      case 'reset-field': {
        const task = VM.findTask(state.model, t.dataset.task);
        VM.reset(state.model, task, t.dataset.key);
        if (state.finalPlan) state.dirty = true;
        recompute(); renderReview();
        break;
      }
      case 'confirm':
      case 'unconfirm':
        state.prog.confirmations[t.dataset.id] = a === 'confirm';
        Progress.save(state.model.examKey, state.prog);
        if (state.finalPlan) state.dirty = true;
        recompute(); renderReview();
        break;
      case 'generate':
        if (!state.reviewed) return;
        recompute();
        state.finalPlan = state.plan;
        state.dirty = false;
        enableTabs();
        goto('procedure');
        break;
      case 'download-links': downloadLinksPage(); break;
      case 'set-view': state.view = t.dataset.view; saveUiPrefs(); renderProcedure(); break;
      case 'set-mode': rememberOpenSections(); state.mode = t.dataset.mode; saveUiPrefs(); renderProcedure(); break;
      case 'goto-step': state.current = Number(t.dataset.index); renderProcedure(); window.scrollTo(0, 0); break;
      case 'next-undone': {
        const flat = flatSteps();
        const order = flat.map((x, i) => i).filter((i) => i > state.current).concat(flat.map((x, i) => i).filter((i) => i <= state.current));
        const nx = order.find((i) => !isDoneFlat(flat[i]));
        if (nx === undefined) Clipboard.toast('未完了のステップはありません');
        else { state.current = nx; renderProcedure(); window.scrollTo(0, 0); }
        break;
      }
      case 'open-step': {
        const idx = flatSteps().findIndex((x) => x.step.uid === t.dataset.uid);
        if (idx >= 0) { state.current = idx; state.view = 'step'; saveUiPrefs(); renderProcedure(); window.scrollTo(0, 0); }
        break;
      }
      case 'jump': state.current = Number(t.dataset.index); state.view = 'step'; goto('procedure'); break;
      case 'reset-progress':
        if (window.confirm('この試験の完了チェックと相違の承認をすべてリセットします。よろしいですか？')) {
          Progress.clear(state.model.examKey);
          state.prog = Progress.load(state.model.examKey);
          recompute();
          state.finalPlan = state.plan;
          renderProgress();
        }
        break;
      default: break;
    }
  });

  // ------------------------------------------------------------------
  loadUiPrefs();
  renderMemo();
  // 過去問データ（tests/fixtures.js）が無い環境では「過去問で試す」を出さない
  if (!window.SES.Fixtures) { const s = document.querySelector('.sample'); if (s) s.hidden = true; }
  loadData().then(() => { restore(); }).catch((err) => {
    const box = document.getElementById('load-error');
    box.hidden = false;
    box.innerHTML = 'テンプレートデータを読み込めませんでした（' + e(err.message) + '）。<br>index.html を直接開くと読み込めません。フォルダ内の <b>start.bat</b> から起動してください。';
  });
})();
