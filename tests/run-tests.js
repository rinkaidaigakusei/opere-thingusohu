/**
 * 解析・テンプレートのテスト。
 * 実行: node tests/run-tests.js
 *
 * 過去問（大学の試験問題）を使うテストは tests/fixtures.js と tests/exam-tests.js にあり、
 * 公開リポジトリには含めていない。2つがある環境では自動で一緒に実行する。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const Parser = require(path.join(root, 'js/parser.js'));
const VM = require(path.join(root, 'js/variable-manager.js'));
const TE = require(path.join(root, 'js/template-engine.js'));

const defs = JSON.parse(fs.readFileSync(path.join(root, 'data/tasks.json'), 'utf8'));
const files = ['aws', 'lamp', 'user-directory', 'basic-auth', 'wordpress', 'jupyter', 'docker'].map((n) =>
  JSON.parse(fs.readFileSync(path.join(root, 'data/templates', n + '.json'), 'utf8')));
const templates = TE.indexTemplates(files);

let pass = 0, fail = 0;
function eq(label, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { pass++; }
  else { fail++; console.log('  NG ' + label + ': expected ' + JSON.stringify(expected) + ' / actual ' + JSON.stringify(actual)); }
}

function load(text) {
  const parsed = Parser.parse(text);
  const model = VM.build(parsed, defs);
  const v = (varName) => (VM.byVar(model, varName) || {});
  const plan = TE.buildPlan(model, defs, templates, { confirmations: {} });
  return { parsed, model, v, plan };
}

// 例として使うアドレス（実在のサーバではない）
const dns = 'ec2-198-51-100-10.compute-1.amazonaws.com';
const pasted = `~ $ chmod 400 "test.pem"
~ $ ssh -i "test.pem" ec2-user@${dns}
The authenticity of host '${dns} (198.51.100.10)' can't be established.
[ec2-user@ip-172-31-0-1 ~]$`;

// ------------------------------------------------------------------
// 手入力モード（問題文なし）
// ------------------------------------------------------------------
console.log('■ 手入力モード');
const man = Parser.createManual([{ type: 'lamp' }, { type: 'userdir' }, { type: 'wordpress' }, { type: 'wordpress' }], defs);
const mm = VM.build(man, defs);
const mv = (n) => VM.byVar(mm, n) || {};
eq('手入力: 課題番号', man.tasks.map((t) => t.number + ':' + t.type + ':' + (t.prefix || '')), ['1:lamp:', '2:userdir:', '3:wordpress:wordpress', '4:wordpress:wordpress_t4']);
eq('手入力: 初期は未設定', mv('linux_user').status, 'unset');
VM.set(mm, mm.server, 'common_password', 'Abc12@');
eq('手入力: 共通パスワードを仮反映', [mv('mysql_root_password').value, mv('mysql_root_password').status], ['Abc12@', 'review']);
VM.set(mm, mm.tasks[1], 'user', 'taro');
const mplan = TE.buildPlan(mm, defs, templates, { confirmations: {} });
eq('手入力: useradd', mplan.sections.find((s) => s.uid === 't2').steps.find((s) => s.templateId === 'ud-useradd').lines[0].text, 'sudo useradd taro');
eq('手入力: 未設定のタイトルは項目名', mplan.sections.find((s) => s.uid === 't2').steps.find((s) => s.templateId === 'ud-index').title, '（作成するファイル名） の作成');
eq('手入力: LAMP一括コマンドは原文のまま', mplan.sections.find((s) => s.type === 'lamp').steps.find((s) => s.templateId === 'lamp-all').lines[0].text, templates['lamp-all'].lines[0].original);
eq('手入力: WordPressのダウンロードは原文のまま', mplan.sections.find((s) => s.uid === 't3').steps.find((s) => s.templateId === 'wp-download').lines[0].text,
  'cd /var/www &&wget https://ja.wordpress.org/latest-ja.tar.gz&&tar xzvf latest-ja.tar.gz');

// 授業の課題・練習の印
const awsLaunch = mplan.sections[0].steps.find((s) => s.templateId === 'aws-launch');
eq('課題: 起動設定に「自由」と「やる」の印', awsLaunch.guide.map((g) => g.practice && g.practice.level), ['free', 'must', 'must', 'must', 'must', 'must', 'must', null]);
eq('課題: 起動設定の値入力欄は出さない', awsLaunch.vars.length, 0);
eq('課題: 説明あり', !!awsLaunch.practiceNote, true);

const rootVar = mplan.sections.find((s) => s.type === 'lamp').steps.find((s) => s.templateId === 'lamp-mysql-password').vars.find((v) => v.var === 'mysql_root_password');
eq('課題: rootパスワードは「自分で決めてOK」', /自分で決めた/.test(rootVar.modeHint), true);

// ------------------------------------------------------------------
// 手順書から値を入力 → 同じ変数を使うステップに反映
// ------------------------------------------------------------------
console.log('■ 手順書からの値入力');
const lampSteps = (p) => p.sections.find((s) => s.type === 'lamp').steps;
let pwStep = lampSteps(mplan).find((s) => s.templateId === 'lamp-mysql-password');
eq('初期パスワード未入力はコピー不可', pwStep.inputs[0].copyable, false);
eq('ステップの変数一覧に初期パスワード', pwStep.vars.map((v) => v.var), ['mysql_root_password', 'mysql_temp_password']);
const ref = mm.vars.mysql_temp_password;
VM.set(mm, ref.task, ref.key, 'Xy7#tmp');
const mplan2 = TE.buildPlan(mm, defs, templates, { confirmations: {} });
pwStep = lampSteps(mplan2).find((s) => s.templateId === 'lamp-mysql-password');
eq('入力後: 初期パスワード', [pwStep.inputs[0].text, pwStep.inputs[0].copyable], ['Xy7#tmp', true]);
eq('入力後: 一括コマンドの欄にも同じ値', lampSteps(mplan2).find((s) => s.templateId === 'lamp-all').inputs[0].text, 'Xy7#tmp');
eq('rootパスワード変更: 最初と設定後のパスワードを両方コピーできる', pwStep.inputs.map((i) => [i.text, i.copyable]), [['Xy7#tmp', true], ['Abc12@', true]]);
eq('入力後: set password', pwStep.lines[1].text, "set password for root@localhost = 'Abc12@';");

// mysqld.log の行から初期パスワードを取り出す
const logLine = '2026-11-19T02:20:10.123456Z 6 [Note] [MY-010454] [Server] A temporary password is generated for root@localhost: Ab3>cd_Ef+g';
eq('初期パスワード: ログの行から抽出', VM.parseTempPassword(logLine), 'Ab3>cd_Ef+g');
eq('初期パスワード: 「root@localhost: …」だけでも抽出', VM.parseTempPassword('root@localhost: xY9#k'), 'xY9#k');
eq('初期パスワード: 行が無ければ null', VM.parseTempPassword('Ab3>cd'), null);
VM.set(mm, ref.task, ref.key, '[ec2-user@ip ~]$ sudo cat /var/log/mysqld.log | grep root\n' + logLine);
eq('初期パスワード: 貼り付けで欄に反映', VM.byVar(mm, 'mysql_temp_password').value, 'Ab3>cd_Ef+g');
VM.set(mm, ref.task, ref.key, 'Plain#pw1');
eq('初期パスワード: パスワードだけ入れてもOK', VM.byVar(mm, 'mysql_temp_password').value, 'Plain#pw1');

// ------------------------------------------------------------------
// 接続情報の貼り付け → publicDNS の置き換え
// ------------------------------------------------------------------
console.log('■ 接続情報');
eq('ターミナル出力から抽出', VM.parseConnection(pasted), { ssh_command: 'ssh -i "test.pem" ec2-user@' + dns, public_dns: dns, ssh_chmod: 'chmod 400 "test.pem"' });
eq('入力欄に改行が消えた形で貼っても抽出', VM.parseConnection(pasted.replace(/\n/g, ' ')).public_dns, dns);
eq('DNSだけでも可', VM.parseConnection(dns).public_dns, dns);
VM.set(mm, mm.server, 'public_dns', pasted);
eq('貼り付け後 public_dns', mv('public_dns').value, dns);
eq('貼り付け後 ssh_command', mv('ssh_command').value, 'ssh -i "test.pem" ec2-user@' + dns);
eq('サーバURL', mv('site_root').value, 'http://' + dns + '/');
// 入力途中の文字はDNSにしない／ssh 欄に貼っても DNS が入る
const mm2 = VM.build(Parser.createManual([{ type: 'lamp' }], defs), defs);
VM.set(mm2, mm2.server, 'public_dns', 'ssh -i');
eq('入力途中はDNSにしない', VM.get(mm2, mm2.server, 'public_dns').value, '');
VM.set(mm2, mm2.server, 'ssh_command', 'ssh -i "a.pem" ec2-user@' + dns);
eq('ssh 欄に貼ってもDNSが入る', VM.get(mm2, mm2.server, 'public_dns').value, dns);
const conn = TE.buildPlan(mm2, defs, templates, { confirmations: {} }).sections[0].steps.find((s) => s.templateId === 'aws-connect');
eq('接続ステップは貼り付け欄1つ（個別の入力欄なし）', [conn.connectPaste, conn.vars.length], [true, 0]);
const pmaPlan = TE.buildPlan(mm, defs, templates, { confirmations: {} });
const pmaSteps = pmaPlan.sections.find((s) => s.type === 'lamp').steps;
eq('phpMyAdmin を開くボタン（インストール・パスワード変更）', ['lamp-phpmyadmin', 'lamp-mysql-password'].map((id) => pmaSteps.find((s) => s.templateId === id).checkUrl.text), ['http://' + dns + '/phpMyAdmin/', 'http://' + dns + '/phpMyAdmin/']);
eq('phpMyAdmin のログイン情報', pmaSteps.find((s) => s.templateId === 'lamp-phpmyadmin').reference.map((r) => r.text), ['root', 'Abc12@']);
eq('WordPressのDB作成にも phpMyAdmin ボタン', pmaPlan.sections.find((s) => s.uid === 't3').steps.find((s) => s.templateId === 'wp-db').checkUrl.text, 'http://' + dns + '/phpMyAdmin/');
// 先生のブログの手順（ユーザー確認・index ファイル作成）
const udSteps = pmaPlan.sections.find((s) => s.uid === 't2').steps;
eq('ユーザー確認 cat /etc/passwd', udSteps.find((s) => s.templateId === 'ud-check-user').lines[0].text, 'cat /etc/passwd');
eq('ファイル名が未入力なら vi はコピー不可', udSteps.find((s) => s.templateId === 'ud-index').lines[0].copyable, false);
eq('作ったページを開くボタン', udSteps.find((s) => s.templateId === 'ud-index').checkUrl.text, 'http://' + dns + '/~taro/');
VM.set(mm, mm.tasks[1], 'index_file_name', 'index.php');
VM.set(mm, mm.tasks[1], 'index_file_content', 'Hello\n<?php phpinfo();?>');
const udIdx = TE.buildPlan(mm, defs, templates, { confirmations: {} }).sections.find((s) => s.uid === 't2').steps.find((s) => s.templateId === 'ud-index');
eq('vi index.php', [udIdx.lines[0].text, udIdx.title], ['vi index.php', 'index.php の作成']);
eq('ファイル内容（2行）', udIdx.fileContent.text, 'Hello\n<?php phpinfo();?>');
eq('ファイル内容の入力欄は複数行', udIdx.vars.find((v) => v.var === 'index_file_content').multiline, true);
eq('index ステップは未登録ではない', udIdx.unregistered, false);
VM.set(mm, mm.tasks[0], 'phpmyadmin_url', 'http://publicDNS/phpMyAdmin/');
eq('URLの publicDNS を置換', mv('phpmyadmin_url').value, 'http://' + dns + '/phpMyAdmin/');

// ------------------------------------------------------------------
// Basic認証（先生のブログの手順）
// ------------------------------------------------------------------
console.log('■ Basic認証');
const bm = VM.build(Parser.createManual([{ type: 'userdir' }, { type: 'basic' }], defs), defs);
const bt = bm.tasks[1];
[['owner', 'taro'], ['parent_dir', 'www'], ['dir', 'security'], ['id', 'member01'], ['password', 'Pw12@']].forEach(([k, v]) => VM.set(bm, bt, k, v));
const bsec = TE.buildPlan(bm, defs, templates, { confirmations: {} }).sections.find((s) => s.type === 'basic');
const bstep = (id) => bsec.steps.find((s) => s.templateId === id);
eq('Basic認証は未登録ではない', bsec.unregistered, false);
eq('htpasswd（&& で連結、IDはBasic認証ID）', bstep('basic-htpasswd').lines[0].text, 'cd /etc/httpd/conf&&sudo touch .htpasswd&&ls -la&&sudo htpasswd -c .htpasswd member01');
eq('htpasswd のパスワード', bstep('basic-htpasswd').inputs[0].text, 'Pw12@');
eq('httpd.conf の Directory', bstep('basic-httpdconf').fileContent.text.split('\n')[0], '<Directory "/home/*/www/security">');
eq('ページ作成（&& で連結）', bstep('basic-page').lines[0].text, 'cd www/&&mkdir security&&cd security&&vi secure.html');
eq('su は持ち主', bstep('basic-su').lines[0].text, 'su - taro');
eq('DirectoryIndex: exit → vi +33 && 再起動', bstep('basic-noindex').lines.map((l) => l.text), ['exit', 'sudo vi +33 /etc/httpd/conf.d/userdir.conf&&sudo systemctl restart httpd.service']);
eq('DirectoryIndex: 確認URL', bstep('basic-noindex').checkUrl.text, 'http://publicDNS/~taro/security/');

// ------------------------------------------------------------------
// WordPress・Jupyter（先生のブログの追加分）
// ------------------------------------------------------------------
console.log('■ WordPress・Jupyter');
const wj = VM.build(Parser.createManual([{ type: 'lamp' }, { type: 'userdir' }, { type: 'wordpress' }, { type: 'jupyter' }], defs), defs);
VM.set(wj, wj.server, 'public_dns', dns);
VM.set(wj, wj.tasks[1], 'user', 'taro');
VM.set(wj, wj.tasks[2], 'user', 'taro');
VM.set(wj, wj.tasks[2], 'install_dir', '/home/taro/www/');
VM.set(wj, wj.tasks[2], 'db_name', 'wordpress');
VM.set(wj, wj.tasks[3], 'port', '8888');
VM.set(wj, wj.tasks[3], 'password', 'Jp12@');
const wjPlan = TE.buildPlan(wj, defs, templates, { confirmations: {} });
const wpIds = wjPlan.sections.find((s) => s.uid === 't3').steps.map((s) => s.templateId);
eq('WordPress: ダウンロード → ブラウザでDB情報 → wp-config の順', wpIds.slice(wpIds.indexOf('wp-download'), wpIds.indexOf('wp-download') + 3), ['wp-download', 'wp-browser-setup', 'wp-config']);
const wbs = wjPlan.sections.find((s) => s.uid === 't3').steps.find((s) => s.templateId === 'wp-browser-setup');
eq('WordPressを開くボタン', wbs.checkUrl.text, 'http://' + dns + '/~taro/wordpress/');
eq('DB情報（DB名・root）', wbs.reference.slice(0, 2).map((r) => r.text), ['wordpress', 'root']);
const jpSteps = wjPlan.sections.find((s) => s.type === 'jupyter').steps;
eq('Jupyterを開くボタン', jpSteps.find((s) => s.templateId === 'jp-start').checkUrl.text, 'http://' + dns + ':8888/tree');
const jstop = jpSteps.find((s) => s.templateId === 'jp-stop');
eq('止め方: lsof -i', jstop.lines[0].text, 'lsof -i');
eq('止め方: PID 未入力の kill はコピー不可', jstop.lines[1].copyable, false);
VM.set(wj, wj.tasks[3], 'pid', '31849');
eq('止め方: PID を入れると kill -9 がコピーできる', TE.buildPlan(wj, defs, templates, { confirmations: {} }).sections.find((s) => s.type === 'jupyter').steps.find((s) => s.templateId === 'jp-stop').lines[1].text, 'kill -9 31849');

// ------------------------------------------------------------------
// インスタンスの自動起動（CloudShell）
// ------------------------------------------------------------------
console.log('■ インスタンスの自動起動');
const al = VM.build(Parser.createManual([{ type: 'lamp' }], defs), defs);
[['server_name', 'Sample01'], ['key_pair_name', 'Sample01'], ['instance_type', 't2.small'], ['storage', '30GB'], ['ports', 'HTTP, HTTPS, 8888']].forEach(([k, v]) => VM.set(al, al.server, k, v));
eq('ストレージの数字', VM.byVar(al, 'storage_gb').value, '30');
eq('ポート番号（22 を追加）', VM.byVar(al, 'ports_tcp').value, '22 80 443 8888');
const launch = TE.buildPlan(al, defs, templates, { confirmations: {} }).sections[0].steps.find((s) => s.templateId === 'aws-auto-launch');
eq('起動コマンドに値が入る', launch.lines[0].text.includes("NAME='Sample01'; KEY='Sample01'; TYPE='t2.small'; SIZE='30'; PORTS='22 80 443 8888'"), true);
eq('起動コマンドはコピーできる', launch.lines[0].copyable, true);
eq('note との比較は出さない', launch.lines[0].changed, false);
const al2 = VM.build(Parser.createManual([{ type: 'lamp' }], defs), defs);
eq('値が無いと起動コマンドはコピー不可', TE.buildPlan(al2, defs, templates, { confirmations: {} }).sections[0].steps.find((s) => s.templateId === 'aws-auto-launch').lines[0].copyable, false);

// ------------------------------------------------------------------
// AIで文字起こしした文（架空の問題）。プロンプトどおりの形と、Markdown で返ってきた形
// ------------------------------------------------------------------
console.log('■ AI文字起こし');
const AI_PLAIN = `2099年度 サーバ構築演習 サンプル
サーバ名 Sample01
マシンイメージ Amazon Linux 2023 AMI(アーキテクチャ変更なし)
インスタンスタイプ t2.small を推奨
ストレージ容量 30GB
キーペア 新規発行
キーペア名:Sample01
ネットワーク設定 HTTP, HTTPS を許可、8888 を開放
・サーバを設定するとき全てのパスワードは、「Sample01@」とする
課題 1: LAMP 環境の構築(50 点)
・root で指定されたパスワードでログインできるかを確認します
・投稿 URL は、「http://publicDNS/phpMyAdmin/」となる。
課題 2: ユーザディレクトリの解放(25 点)
作成するユーザ名は「taro」、パスワードは「Sample01@」とする。
公開ディレクトリは「www」とし、新規作成したユーザの公開フォルダ内に index.html を作成しなさい。index.html の内容は、以下のとおりとします。
Hello 学籍番号
・投稿 URL は、「http://publicDNS/~taro/」となる。
課題 3: Jupyter 環境の構築(25 点)
Jupyter 環境を設置するユーザ taro
Jupyter にログインするパスワード Sample01@
Jupyter にアクセスするポート 8888
・投稿 URL は、「http://publicDNS:8888」 となる
以上`;
const AI_MARKDOWN = '```\n' + `# 2099年度 サーバ構築演習 サンプル

| 項目 | 内容 |
|---|---|
| サーバ名 | Sample01 |
| マシンイメージ | Amazon Linux 2023 AMI(アーキテクチャ変更なし) |
| インスタンスタイプ | t2.small を推奨 |
| ストレージ容量 | 30GB |
| キーペア | 新規発行 キーペア名:Sample01 |
| ネットワーク設定 | HTTP, HTTPS を許可、8888 を開放 |

- サーバを設定するとき全てのパスワードは、「Sample01@」とする

## **課題 1: LAMP 環境の構築(50 点)**
- root で指定されたパスワードでログインできるかを確認します
- 投稿 URL は、「http://publicDNS/phpMyAdmin/」となる。

## **課題 2: ユーザディレクトリの解放(25 点)**
作成するユーザ名は「**taro**」、パスワードは「Sample01@」とする。
公開ディレクトリは「www」とし、新規作成したユーザの公開フォルダ内に index.html を作成しなさい。index.html の内容は、以下のとおりとします。
Hello 学籍番号
- 投稿 URL は、「http://publicDNS/~taro/」となる。

## **課題 3: Jupyter 環境の構築(25 点)**
| Jupyter 環境を設置するユーザ | taro |
|---|---|
| Jupyter にログインするパスワード | Sample01@ |
| Jupyter にアクセスするポート | 8888 |
- 投稿 URL は、「http://publicDNS:8888」 となる
以上` + '\n```';
const KEYS = ['server_name', 'instance_type', 'storage', 'key_pair_name', 'ports', 'common_password', 'mysql_root_password', 'linux_user', 'linux_password', 'public_dir', 'index_file_name', 'index_file_content', 'userdir_url', 'jupyter_user', 'jupyter_password', 'jupyter_port', 'jupyter_url'];
const aiPlain = load(AI_PLAIN);
const aiMd = load(AI_MARKDOWN);
eq('AI(プロンプトどおり): 課題', aiPlain.parsed.tasks.map((t) => t.type), ['lamp', 'userdir', 'jupyter']);
eq('AI(プロンプトどおり): 値', KEYS.map((k) => aiPlain.v(k).value), ['Sample01', 't2.small', '30GB', 'Sample01', 'HTTP, HTTPS, 8888', 'Sample01@', 'Sample01@', 'taro', 'Sample01@', 'www', 'index.html', 'Hello 学籍番号', 'http://publicDNS/~taro/', 'taro', 'Sample01@', '8888', 'http://publicDNS:8888']);
eq('AI(Markdown): 課題', aiMd.parsed.tasks.map((t) => t.type), ['lamp', 'userdir', 'jupyter']);
eq('AI(Markdown): 値はプロンプトどおりの場合と同じ', KEYS.map((k) => aiMd.v(k).value), KEYS.map((k) => aiPlain.v(k).value));
eq('判読不能があれば警告', load(AI_PLAIN.replace('Sample01@」とする', '［判読不能］」とする')).parsed.warnings.some((w) => /判読不能/.test(w)), true);
eq('プロンプトのファイルがある', fs.readFileSync(path.join(root, 'data/ai-prompt.txt'), 'utf8').includes('課題 番号:'), true);

// ------------------------------------------------------------------
// リンク一覧（自動実行のあと、ツールからダウンロードする links.html）
// 自動実行（Python）と同じ並び・名前かは auto/test_auto.py が確かめる
// ------------------------------------------------------------------
console.log('■ リンク一覧');
const LP = require(path.join(root, 'js/links-page.js'));
eq('記事の名前（英数字とハイフン）', LP.asciiSlug('Mogi 9425999'), 'mogi-9425999');
eq('記事の名前（日本語だけなら post-ユーザー）', LP.asciiSlug('日本語のタイトル', 'post-taro'), 'post-taro');
eq('表示される文字（PHP の行は飛ばす）', LP.expectText('<?php phpinfo();?>\n<h1>Welcome 9425999</h1>'), 'Welcome 9425999');
const lvars = { mysql_root_password: 'Pw12@xyz', linux_user: 'kaiyou', linux_password: 'Pw12@xyz', index_file_name: 'index.php', index_file_content: 'Welcome 9425999',
  basic_auth_owner: 'kaiyou', basic_auth_dir: 'member', basic_auth_id: 'member01', basic_auth_password: 'Bp<&>"\'',
  wordpress_user: 'kaiyou', wordpress_post_title: 'Mogi 9425999', wordpress_login_user: 'wp9425999', wordpress_password: 'Wp12@x', jupyter_port: '8888', jupyter_password: 'Jp12@x' };
const ll = LP.build(lvars, ['jupyter', 'lamp', 'userdir', 'basic', 'wordpress'], dns);
eq('リンク一覧: 課題の順番は自動実行と同じ', ll.map((l) => l.task.slice(0, 3)).filter((t, i, a) => a.indexOf(t) === i), ['課題1', '課題2', '課題3', '課題4', '課題5']);
eq('リンク一覧: ★提出URL', ll.filter((l) => l.submit).map((l) => l.url), ['http://' + dns + '/phpMyAdmin/', 'http://' + dns + '/~kaiyou/', 'http://' + dns + '/~kaiyou/member/',
  'http://' + dns + '/~kaiyou/wordpress/?name=mogi-9425999', 'http://' + dns + ':8888/']);
eq('リンク一覧: 選んだ課題だけ', LP.build(lvars, ['lamp'], dns).length, 2);
const lhtml = LP.html(ll, '模擬試験');
eq('ページ: パスワードは ●●● で隠す（type=password）と「表示」', /type="password" value="Pw12@xyz"/.test(lhtml) && lhtml.includes('<button onclick="sw(this)">表示</button>'), true);
eq('ページ: 記号入りのパスワードもこわれない', lhtml.includes('value="Bp&lt;&amp;&gt;&quot;&#x27;"'), true);
eq('ページ: 外部の読み込みが無い', /<script src|<link |https?:\/\/(?!ec2-)/.test(lhtml.replace(/http:\/\/ec2-[^"]+/g, '')), false);

// ------------------------------------------------------------------
// 過去問（あれば）
// ------------------------------------------------------------------
let F = null, examTests = null;
try { F = require('./fixtures.js'); examTests = require('./exam-tests.js'); } catch (e) { F = null; }
if (F && examTests) examTests({ eq, load, VM, TE, templates, defs, F, pasted, dns });
else console.log('※ 過去問のテスト（tests/fixtures.js・tests/exam-tests.js）が無いためスキップしました');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
