/**
 * storage.js — 今の作業（問題文の解析結果・入力した値・パスワード・表示位置）をこのPCのブラウザに保存する。
 *
 * - 保存先は localStorage（このPC・このブラウザの中だけ。外部には送信しない）
 * - 保存は1つだけ。開くと前回の続きを復元し、「新規」で消して最初から始める
 * - パスワードも保存する（ユーザーの希望。同じPC・ブラウザを使う人には見える可能性がある）
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});
  const KEY = 'ses-save';
  const VERSION = 1;

  function store() {
    try { return global.localStorage || null; } catch (e) { return null; }
  }

  function save(data) {
    const s = store();
    if (!s) return false;
    try {
      s.setItem(KEY, JSON.stringify(Object.assign({ v: VERSION, savedAt: new Date().toISOString() }, data)));
      return true;
    } catch (e) { return false; }
  }

  function load() {
    const s = store();
    if (!s) return null;
    try {
      const d = JSON.parse(s.getItem(KEY) || 'null');
      return d && d.v === VERSION ? d : null;
    } catch (e) { return null; }
  }

  function clear() {
    const s = store();
    if (s) s.removeItem(KEY);
  }

  /** このアプリが保存したものをすべて消す（作業・完了チェック・メモ・表示設定） */
  function clearAll() {
    const s = store();
    if (!s) return;
    Object.keys(s).filter((k) => /^ses-/.test(k)).forEach((k) => s.removeItem(k));
    try { global.sessionStorage && Object.keys(global.sessionStorage).filter((k) => /^ses-/.test(k)).forEach((k) => global.sessionStorage.removeItem(k)); } catch (e) { /* ignore */ }
  }

  SES.SaveStore = { save, load, clear, clearAll };
})(typeof window !== 'undefined' ? window : globalThis);
