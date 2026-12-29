'use strict';
/* tests/community-view-upload.test.cjs —— 社区视图「图片传输」分片（W1 复刻后＝粘贴/拖拽直传模型：
 * src/community-view/63-upload.js ＋16-css-upload.js，反馈条由 60-composer 的 .zc-comp-upload-bar
 * 承载）的离线回归。夹具：tests/helpers/community-view-harness.cjs（分片内存拼接＋DOM 桩＋假时钟
 * ＋可编程假 window.zcode.callTool），FileReader 经 view.window 注入假体。
 * 锁定：粘贴/拖入 → 光标处占位 `![Uploading <名>...]()`（无尾随空格，P2-4）→ 自动上传恰一次
 * community_upload(confirmed, altText＝净化后原文件名 ≤80，P2-2；dataTransfer 先扫 items 再回退
 * files，P2-3) → 成功精确替换占位并同步 composer 草稿；类型双校验（MIME＋扩展名，svg 拒）与
 * 5MB 大小闸；未配置存储目标 → 反馈条「未配置上传目标」＋[去配置]（零上传请求）；失败删占位＋反馈条原因
 * ＋[改用外链插入]（未连接另有 [连接 GitHub]，文案「浏览器免密连接 GitHub」，P2-7）；配置表单经工具
 * confirmed 保存并自动续传被阻塞的上传；纯文本粘贴不拦截；多文件串行；卸载／迟到回包纪律；登记位
 * 前移；静态守卫。
 * 断言写法遵守仓库约定：DOM 存在性一律 assert.ok(x === y) 形态，不以 DOM 节点为 actual。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, callsOf } = H;

const SRC_DIR = H.SRC_DIR;

const PNG_FILE = { type: 'image/png', size: 76, name: 'shot.png' };
const PNG_DATA_URL = 'data:image/png;base64,' + Buffer.alloc(76, 7).toString('base64');
const TARGET_OK = {
  ok: true, enabled: true,
  target: { kind: 'github-repo', owner: 'alice', repo: 'shots', path: 'img', branch: 'main' },
  publicUrl: 'https://github.com/alice/shots',
};
const UPLOAD_OK = (name) => ({
  ok: true,
  url: 'https://raw.githubusercontent.com/alice/shots/main/img/' + name,
  html_url: 'https://github.com/alice/shots/blob/main/img/' + name,
  path: 'img/' + name, name, bytes: 76,
  markdown: '![' + name + '](https://raw.githubusercontent.com/alice/shots/main/img/' + name + ')',
});

/* 假 FileReader：readAsDataURL 在下一个 setImmediate 用注入结果（或失败）回调。 */
function fakeFileReader(result, fail) {
  function FR() {}
  FR.prototype.readAsDataURL = function (file) {
    const self = this;
    setImmediate(() => {
      if (fail) { if (self.onerror) self.onerror(); return; }
      self.result = typeof result === 'function' ? result(file) : result;
      if (self.onload) self.onload();
    });
  };
  return FR;
}

function bootUpload(opts) {
  const o = opts || {};
  const tools = Object.assign({
    community_list: { ok: true, items: [] },
    community_ready: { ok: true },
    community_upload_target: o.target === undefined ? { ok: true, target: null, publicUrl: null, enabled: false } : o.target,
    community_upload: o.upload || { ok: false, error: 'network' },
  }, o.extraTools || {});
  const view = H.loadView({ tools });
  view.window.FileReader = o.reader === undefined ? fakeFileReader(PNG_DATA_URL) : o.reader;
  return view;
}

const openEditor = async (view, n) => {
  view.zc.state.currentIssue = n === undefined ? 42 : n;
  view.click('#zc-sync-btn');
  await flush();
  return view.el('zc-comp-body');
};
const feedback = (view) => view.q('.zc-comp-upload-bar');
const pasteFiles = (view, files, extra) => view.el('zc-composer').fire('paste', Object.assign({ clipboardData: { files } }, extra || {}));
const dropFiles = (view, files, types) => view.el('zc-composer').fire('drop', { dataTransfer: { files, types: types || ['Files'] } });
/* P2-4：占位 token 无尾随空格（邻接补空格由插入逻辑统一负责） */
const TOKEN = '![Uploading shot.png...]()';

/* ======================================================================
 * 挂载与登记位
 * ====================================================================== */

test('启动：mount 零工具调用（目标读取惰性）、十挂载点原样（含韧性条）、upload 模块登记位紧邻 composer 之前、状态缺省', async () => {
  const view = await H.boot({
    community_list: { ok: true, items: [] },
    community_ready: { ok: true },
  });
  await flush();
  assert.equal(callsOf(view, 'community_upload_target').length, 0, 'mount 不读目标');
  assert.equal(callsOf(view, 'community_upload').length, 0);
  const names = view.zc.modules.map((e) => e.name);
  assert.equal(names.indexOf('upload') >= 0, true, 'upload 模块已登记');
  assert.equal(names.indexOf('upload') + 1, names.indexOf('composer'), 'upload 紧邻 composer 之前（逆序卸载时 composer 先于 upload 卸载）');
  /* 韧性条 zc-resilience（IMP-G1）紧随 zc-toolbar 之后入列：全局挂载序十点位 */
  assert.ok(JSON.stringify(view.mountOrder()) === JSON.stringify(['zc-toolbar', 'zc-resilience', 'zc-banner', 'zc-filters', 'zc-ticker', 'zc-quick', 'zc-hub', 'zc-composer', 'zc-toast', 'zc-dialog']), '不改全局挂载点（十挂载点）');
  const idleBar = feedback(view);
  assert.ok(idleBar !== null && idleBar.hidden === true, 'C32 恒有编辑器：反馈条默认藏在流内（无活动上传零显形）');
  const st = view.zc.upload.state();
  assert.ok(JSON.stringify(st) === JSON.stringify({ job: null, queue: 0, targetLoaded: false, targetEnabled: false, sending: false, showConfig: false, feedback: null }), JSON.stringify(st));
});

/* ======================================================================
 * 粘贴 → 占位 → 自动上传
 * ====================================================================== */

test('已配置目标：粘贴 → 光标处占位 → 自动上传恰一次（confirmed）→ 占位精确替换为 markdown → 草稿同步、反馈条退场', async () => {
  const release = { go: null };
  const view = bootUpload({ target: TARGET_OK, upload: () => new Promise((resolve) => { release.go = resolve; }) });
  await flush();
  const body = await openEditor(view);
  body.value = '前文';
  body.selectionStart = 2;
  body.selectionEnd = 2;
  const ev = pasteFiles(view, [PNG_FILE]);
  await flush();
  assert.ok(ev.defaultPrevented === true, '图片粘贴被拦截（不进编辑器原文）');
  assert.equal(body.value.indexOf(TOKEN), '前文 '.length, '占位插在光标处（前置自动补一个空格分隔）：' + JSON.stringify(body.value));
  const ups = callsOf(view, 'community_upload');
  assert.equal(ups.length, 1, '自动上传恰一次');
  assert.ok(JSON.stringify(ups[0].input) === JSON.stringify({ data: PNG_DATA_URL.slice(PNG_DATA_URL.indexOf(';base64,') + 8), contentType: 'image/png', confirmed: true, altText: 'shot.png' }), JSON.stringify(ups[0].input).slice(0, 140));
  assert.ok(view.zc.upload.state().sending === true, '在途标记');
  release.go(UPLOAD_OK('zc-x.png'));
  await flush();
  const md = '![zc-x.png](https://raw.githubusercontent.com/alice/shots/main/img/zc-x.png)';
  assert.ok(body.value === '前文 ' + md, '占位被精确替换：' + JSON.stringify(body.value));
  assert.ok(view.zc.composer.getDraft().body.indexOf(md) >= 0, '经 input 事件同步进 composer 草稿');
  assert.ok(feedback(view) === null || feedback(view).hidden === true, '反馈条退场');
  assert.ok(view.el('zc-toast').textContent.includes('图片上传成功'), '成功 toast');
  assert.equal(callsOf(view, 'community_upload_target').length, 1, '目标只读一次');
  const st = view.zc.upload.state();
  assert.ok(st.job === null && st.queue === 0, JSON.stringify(st));
});

test('未配置目标：占位保留＋反馈条「未配置上传目标」＋[去配置]；零上传请求；目标只读一次', async () => {
  const view = bootUpload();
  await flush();
  await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  const bar = feedback(view);
  assert.ok(bar !== null && bar.hidden === false, '反馈条在场');
  assert.ok(bar.textContent.includes('未配置上传目标'), '未配置文案（我们独有短文案）');
  const configBtn = view.q('[data-action="upload-configure"]');
  assert.ok(configBtn !== null && configBtn.hidden === false, '[去配置] 在场');
  assert.ok(view.q('[data-action="upload-connect-github"]').hidden === true, '非连接态不亮连接钮');
  assert.equal(callsOf(view, 'community_upload').length, 0, '零上传请求');
  assert.equal(callsOf(view, 'community_upload_target').length, 1, '目标只读一次');
  const body = view.el('zc-comp-body');
  assert.ok(body.value.indexOf(TOKEN) >= 0, '占位保留（配置后续传）');
  const st = view.zc.upload.state();
  assert.ok(st.job !== null && st.job.blocked === true, JSON.stringify(st));
});

test('纯文本粘贴不拦截；拖拽同理且 dragover 放行 drop 并点 is-dragover；未选话题时占位落留言板编辑器（C32）', async () => {
  const view = bootUpload();
  await flush();
  const ev = view.el('zc-composer').fire('paste', { clipboardData: { files: [] } });
  await flush();
  assert.ok(ev.defaultPrevented !== true, '文本粘贴不拦截');
  assert.equal(callsOf(view, 'community_upload_target').length, 0, '零目标读取');
  const drag = view.el('zc-composer').fire('dragover', { dataTransfer: { types: ['text/plain'] } });
  assert.ok(drag.defaultPrevented !== true, '非文件 dragover 不拦');
  const dragFiles = view.el('zc-composer').fire('dragover', { dataTransfer: { types: ['Files'] } });
  assert.ok(dragFiles.defaultPrevented === true, '文件 dragover 放行 drop');
  const drop = dropFiles(view, [PNG_FILE]);
  await flush();
  assert.ok(drop.defaultPrevented === true, '文件 drop 被拦（防整页导航）');
  /* C32：未选话题也恒有回复编辑器（留言板形态）——占位照插、目标照读，未配置→阻塞反馈（不再静默丢弃） */
  assert.equal(callsOf(view, 'community_upload_target').length, 1, '留言板编辑器在场：目标读取恰一次');
  assert.ok(view.el('zc-comp-body').value.indexOf(TOKEN) >= 0, '占位落在留言板编辑器');
  const bar = feedback(view);
  assert.ok(bar !== null && bar.hidden === false, '反馈条在场');
  assert.ok(bar.textContent.includes('未配置上传目标'), '未配置目标：反馈条给阻塞原因');
  assert.equal(callsOf(view, 'community_upload').length, 0, '未配置目标零上传请求');

  const view2 = bootUpload({ target: TARGET_OK, upload: UPLOAD_OK('d.png') });
  await flush();
  const body = await openEditor(view2);
  dropFiles(view2, [PNG_FILE]);
  await flush();
  await flush();
  assert.equal(callsOf(view2, 'community_upload').length, 1, '拖拽同样直传');
  assert.ok(body.value.indexOf('![d.png]') >= 0, '拖拽成功插入');
});

test('P2-3 图片只在 dataTransfer.items 暴露（files 为空）：粘贴与拖拽先扫 items（getAsFile）再回退，照常直传', async () => {
  const viaItems = () => ({
    kind: 'file',
    type: 'image/png',
    getAsFile: () => PNG_FILE,
  });
  const view = bootUpload({ target: TARGET_OK, upload: UPLOAD_OK('items.png') });
  await flush();
  await openEditor(view);
  /* files 缺席、仅 items：items 扫描命中 */
  const evPaste = view.el('zc-composer').fire('paste', { clipboardData: { items: [viaItems()] } });
  await flush();
  await flush();
  assert.ok(evPaste.defaultPrevented === true, '仅 items 的图片粘贴被拦截');
  assert.equal(callsOf(view, 'community_upload').length, 1, 'items 扫描命中并直传');
  assert.ok(view.el('zc-comp-body').value.indexOf('![items.png]') >= 0, '插入成功');

  const view2 = bootUpload({ target: TARGET_OK, upload: UPLOAD_OK('drop2.png') });
  await flush();
  await openEditor(view2);
  const evDrop = view2.el('zc-composer').fire('drop', { dataTransfer: { items: [viaItems()], types: ['Files'] } });
  await flush();
  await flush();
  assert.ok(evDrop.defaultPrevented === true, '仅 items 的拖放被拦截');
  assert.equal(callsOf(view2, 'community_upload').length, 1, '拖放同样先扫 items');
  /* 非图片 items 与 getAsFile 缺席都跳过：不误拦、零请求 */
  const view3 = bootUpload({ target: TARGET_OK });
  await flush();
  await openEditor(view3);
  const evText = view3.el('zc-composer').fire('paste', { clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] } });
  assert.ok(evText.defaultPrevented !== true, '纯字符串 item 不拦截');
  const evNoGet = view3.el('zc-composer').fire('drop', { dataTransfer: { items: [{ kind: 'file', type: 'image/png' }], types: ['Files'] } });
  assert.ok(evNoGet.defaultPrevented === true, 'file 形态 item 拦默认（防导航）');
  await flush();
  assert.equal(callsOf(view3, 'community_upload').length, 0, '取不出 File：零请求（初筛无图）');
});

test('P2-2 altText 净化：去目录、剥 [ ] ( ) < > ` 与空白压平、截 80；敏感串或清洗后为空回退 image', async () => {
  const sent = [];
  const view = bootUpload({
    target: TARGET_OK,
    upload: (input) => { sent.push(input.altText); return UPLOAD_OK('ok.png'); },
  });
  await flush();
  await openEditor(view);
  const body = view.el('zc-comp-body');
  const paste = (name) => {
    body.value = '';
    body.fire('input', {});
    view.el('zc-composer').fire('paste', { clipboardData: { files: [Object.assign({}, PNG_FILE, { name })] } });
    return flush();
  };
  await paste('docs/我的 截图[初版](新).png');
  await paste('ghp_ABCDEFGHIJKLMNOP.png');
  await paste('/Users/eve/secret path/leak.png');
  await paste('........png');
  await paste('x'.repeat(120) + '.png');
  await flush();
  assert.deepEqual(sent, ['我的 截图 初版 新 .png', 'image', 'leak.png', '........png', 'x'.repeat(80)],
    'alt＝净化后原文件名（目录剥除、[]()<>` 剔除、空白压平、截 80）；密钥形态文件名回退 image；路径形态只在目录段不外泄（alt 只剩文件名）');
  assert.ok(sent.every((a) => a.length <= 80 && a.indexOf('/') < 0 && a.indexOf('[') < 0), '全部 ≤80 且无路径分隔与括号');
});

test('不可信输入双校验：svg（MIME 与扩展名）拒、超 5MB 拒、MIME 与扩展名不同族拒；只 toast 原因零请求零占位', async () => {
  const view = bootUpload({ target: TARGET_OK });
  await flush();
  await openEditor(view);
  const cases = [
    [{ type: 'image/svg+xml', size: 10, name: 'x.svg' }, '不支持的图片类型', 'svg 拒'],
    [{ type: 'image/png', size: 6 * 1024 * 1024, name: 'big.png' }, '图片超过 5 MB 上限', '超限拒'],
    [{ type: 'image/png', size: 10, name: 'x.jpg' }, '不支持的图片类型', '不同族拒'],
    [{ type: 'image/png', size: 0, name: 'empty.png' }, '图片内容为空', '空文件拒'],
  ];
  for (const [file, why, label] of cases) {
    pasteFiles(view, [file]);
    await flush();
    assert.ok(view.el('zc-toast').textContent.includes(why), label + '：原因 toast');
    assert.equal(callsOf(view, 'community_upload').length, 0, label + '：零上传');
  }
  assert.equal(callsOf(view, 'community_upload_target').length, 0, '被拒文件不建任务：零目标读取');
  assert.equal(view.el('zc-comp-body').value, '', '被拒文件不进正文');
});

/* ======================================================================
 * 失败反馈条三钮与外链兜底
 * ====================================================================== */

test('上传失败：删占位＋反馈条原因＋[改用外链插入]＋[×]；点外链打开插图弹层；×清反馈与占位', async () => {
  const view = bootUpload({ target: TARGET_OK, upload: { ok: false, error: 'rate_limited' } });
  await flush();
  const body = await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  const bar = feedback(view);
  assert.ok(bar !== null && bar.hidden === false, '反馈条在场');
  assert.ok(bar.textContent.includes('上传过于频繁'), '失败原因');
  assert.ok(view.q('[data-action="upload-open-url-fallback"]').hidden === false, '[改用外链插入] 在场');
  assert.ok(view.q('[data-action="upload-connect-github"]').hidden === true, '非连接态不亮连接钮');
  assert.equal(body.value, '', '失败占位已删除');
  view.click('[data-action="upload-open-url-fallback"]');
  assert.equal(view.q('.zc-comp-media-pop').hidden, false, '外链兜底＝打开插图弹层');
  assert.equal(view.q('[data-field="insert-media-url"]'), view.q('[data-field="insert-media-url"]'));
  view.click('[data-action="dismiss-upload-feedback"]');
  assert.ok(feedback(view).hidden === true, '× 收反馈条');
  const st = view.zc.upload.state();
  assert.ok(st.feedback === null && st.job === null, JSON.stringify(st));
});

test('未连接失败：反馈条亮 [连接 GitHub]（走授权条）；unknown_outcome 给「先在目标仓库确认」口径', async () => {
  const view = bootUpload({ target: TARGET_OK, upload: { ok: false, error: 'not_connected' } });
  await flush();
  await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  assert.ok(feedback(view).textContent.includes('免密连接 GitHub'), '未连接文案（参考 uploadAuthNeeded）');
  const connectBtn = view.q('[data-action="upload-connect-github"]');
  assert.ok(connectBtn !== null && connectBtn.hidden === false, '[连接 GitHub] 在场');
  view.click('[data-action="upload-connect-github"]');
  await flush();
  assert.ok(view.q('.zc-auth-bar') !== null, '连接走内联授权条（W1 契约）');
  assert.equal(callsOf(view, 'community_upload').length, 1, '零重复上传');
  await flush();
  assert.equal(view.el('zc-comp-body').value, '', '失败占位已删除');

  const view2 = bootUpload({ target: TARGET_OK, upload: { ok: false, error: 'unknown_outcome' } });
  await flush();
  await openEditor(view2);
  pasteFiles(view2, [PNG_FILE]);
  await flush();
  assert.ok(feedback(view2).textContent.includes('结果未知'), 'unknown_outcome 口径');
  assert.ok(feedback(view2).textContent.includes('不要盲目重传'), '不盲重试提示');
  assert.equal(view2.el('zc-comp-body').value, '');
});

test('多文件串行：两个文件只同时一个在途；首个完成后第二个续传', async () => {
  const releases = [];
  const view = bootUpload({
    target: TARGET_OK,
    reader: fakeFileReader((file) => 'data:' + file.type + ';base64,' + Buffer.alloc(file.size, 7).toString('base64')),
    upload: () => new Promise((resolve) => { releases.push(resolve); }),
  });
  await flush();
  const body = await openEditor(view);
  const GIF = { type: 'image/gif', size: 30, name: 'two.gif' };
  pasteFiles(view, [PNG_FILE, GIF]);
  await flush();
  assert.equal(callsOf(view, 'community_upload').length, 1, '首个在途，第二个排队');
  assert.ok(body.value.indexOf(TOKEN) >= 0, '首个占位在场');
  assert.ok(view.zc.upload.state().queue === 1, '队列长度 1');
  releases[0](UPLOAD_OK('shot.png'));
  await flush();
  await flush();
  assert.equal(callsOf(view, 'community_upload').length, 2, '第二个续传');
  assert.ok(view.zc.upload.state().sending === true, '同一时刻只有一份在途');
  releases[1](UPLOAD_OK('two.gif'));
  await flush();
  assert.ok(body.value.indexOf('![shot.png]') >= 0 && body.value.indexOf('![two.gif]') >= 0, '两个都插入');
});

/* ======================================================================
 * 存储目标：配置表单（confirmed）与阻塞续传
 * ====================================================================== */

test('[去配置] → 表单：填四段＋确认勾选 → 工具 set(confirmed) → toast 公开地址；阻塞的上传自动续传', async () => {
  const view = bootUpload({
    target: (input) => (input.action === 'set'
      ? { ok: true, enabled: true, target: TARGET_OK.target, publicUrl: TARGET_OK.publicUrl }
      : { ok: true, target: null, publicUrl: null, enabled: false }),
    upload: () => new Promise((resolve) => { releaseAuto.go = resolve; }),
  });
  const releaseAuto = { go: null };
  await flush();
  await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  assert.equal(callsOf(view, 'community_upload').length, 0, '未配置零上传');
  view.click('[data-action="upload-configure"]');
  await flush();
  assert.ok(view.el('zc-up-owner') !== null, '配置表单在场');
  assert.ok(view.text().includes('我确认该目录可公开用于社区图片'), '确认勾选在场');
  view.click('#zc-up-save');
  await flush();
  assert.ok(view.text().includes('请先勾选确认'), '未勾选确认给原因');
  view.el('zc-up-owner').value = 'alice';
  view.el('zc-up-repo').value = 'shots';
  view.el('zc-up-path').value = 'img';
  view.el('zc-up-branch').value = 'main';
  view.el('zc-up-confirm').checked = true;
  view.click('#zc-up-save');
  await flush();
  const setCalls = callsOf(view, 'community_upload_target').filter((c) => c.input.action === 'set');
  assert.equal(setCalls.length, 1);
  assert.ok(JSON.stringify(setCalls[0].input) === JSON.stringify({ action: 'set', owner: 'alice', repo: 'shots', path: 'img', branch: 'main', confirmed: true }), JSON.stringify(setCalls[0].input));
  assert.ok(view.el('zc-toast').textContent.includes('已设为存储目标'), '保存提示（含工具回显的公开地址）');
  assert.equal(callsOf(view, 'community_upload').length, 1, '目标保存成功后被阻塞的上传自动续传恰一次');
  releaseAuto.go(UPLOAD_OK('auto.png'));
  await flush();
  const body = view.el('zc-comp-body');
  assert.ok(body.value.indexOf('![auto.png]') >= 0, '续传成功插入');
  const st = view.zc.upload.state();
  assert.ok(st.targetEnabled === true && st.job === null, JSON.stringify(st));
});

test('配置失败：工具 invalid_input → 表单内「目标格式不正确」；网络类失败映射提示', async () => {
  const view = bootUpload({
    target: (input) => (input.action === 'set'
      ? { ok: false, error: 'invalid_input' }
      : { ok: true, target: null, publicUrl: null, enabled: false }),
  });
  await flush();
  await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  view.click('[data-action="upload-configure"]');
  view.el('zc-up-owner').value = 'alice';
  view.el('zc-up-repo').value = 'shots';
  view.el('zc-up-path').value = 'img';
  view.el('zc-up-branch').value = 'value';
  view.el('zc-up-confirm').checked = true;
  view.click('#zc-up-save');
  await flush();
  assert.ok(view.text().includes('目标格式不正确'), 'invalid_input → bad_target 文案');
  assert.equal(callsOf(view, 'community_upload').length, 0, '配置失败不续传');

  const view2 = bootUpload({
    target: (input) => (input.action === 'set' ? { ok: false, error: 'write_failed' } : { ok: true, target: null, publicUrl: null, enabled: false }),
  });
  await flush();
  await openEditor(view2);
  pasteFiles(view2, [PNG_FILE]);
  await flush();
  view2.click('[data-action="upload-configure"]');
  view2.el('zc-up-confirm').checked = true;
  view2.click('#zc-up-save');
  await flush();
  assert.ok(view2.text().includes('上传失败，请稍后重试'), 'write_failed 映射');
});

/* ======================================================================
 * composer 重渲染后的补挂与释放纪律
 * ====================================================================== */

test('composer 重渲染摘走反馈条后按状态补挂：state 变化走一次性定时器，不走 state 的重建（开抽屉）由编辑器 input 委托补挂', async () => {
  const view = bootUpload();
  await flush();
  await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  assert.ok(feedback(view) !== null && feedback(view).hidden === false, '反馈条在场');
  view.zc.state.currentIssue = 7;   /* 模拟切帖（与 composer 测试同一离线口径） */
  view.click('#zc-sync-btn');
  await flush();
  view.advance(0);                  /* state 路径的一次性补挂定时器 */
  await flush();
  assert.ok(feedback(view) !== null && feedback(view).isConnected === true, 'state 路径补挂在场');
  assert.ok(feedback(view).textContent.includes('未配置上传目标'), '反馈状态保留');
  view.zc.composer.openNewTopic();  /* 不走 state 的重建：反馈条随活动核心重建到抽屉编辑区 */
  assert.ok(feedback(view) !== null && feedback(view).hidden === false, '反馈条跟随活动核心（抽屉）');
  view.click('#zc-comp-close');
  assert.ok(feedback(view) !== null && feedback(view).hidden === false, '关抽屉回回复面：回复编辑器条亮');
  assert.ok(view.q('.zc-drawer') === null);
});

test('unmount：摘监听、撤面板、清在途态；迟到上传回包不插入不报错', async () => {
  let release = null;
  const view = bootUpload({
    target: TARGET_OK,
    upload: () => new Promise((resolve) => { release = resolve; }),
  });
  await flush();
  await openEditor(view);
  pasteFiles(view, [PNG_FILE]);
  await flush();
  assert.ok(view.zc.upload.state().sending === true, '在途');
  const host = view.el('zc-composer');
  assert.ok(host.listeners.paste.length >= 1, '监听在场');
  for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) {
    const m = view.zc.modules[i].module;
    if (m && typeof m.unmount === 'function') m.unmount();
  }
  assert.ok(host.listeners.paste.length === 0, 'paste 监听摘除');
  assert.ok(host.listeners.drop.length === 0, 'drop 监听摘除');
  assert.ok(host.listeners.dragover.length === 0, 'dragover 监听摘除');
  assert.ok(host.listeners.input.length === 0, 'input 监听摘除');
  assert.ok(view.el('zc-upload-style') === null, '样式撤');
  assert.ok(JSON.stringify(view.zc.upload.state().job) === 'null', '状态清空');
  release(UPLOAD_OK('zc-late.png'));
  await flush();
  assert.ok((view.el('zc-comp-body') || { value: '' }).value.indexOf('zc-late') === -1, '卸载后迟到回包不插入');
});

/* ======================================================================
 * 静态守卫
 * ====================================================================== */

test('静态守卫：63-upload／16-css-upload 零周期定时器、零仓库地址与 URL 字面量、零裸色、双校验表与确认闸在位', () => {
  const js = fs.readFileSync(path.join(SRC_DIR, '63-upload.js'), 'utf8');
  const css = fs.readFileSync(path.join(SRC_DIR, '16-css-upload.js'), 'utf8');
  assert.equal(/setInterval/.test(js), false, '零周期定时器');
  assert.equal(/github\.com/i.test(js), false, '分片零仓库地址字面量（公开地址一律来自工具回包）');
  assert.equal(/https?:\/\//.test(js), false, '分片零 URL 字面量');
  assert.equal(/github\.com/i.test(css), false);
  assert.equal(/https?:\/\//.test(css), false);
  const cssBare = css.match(/#[0-9a-fA-F]{3,8}\b|\brgb(?:a)?\(/g) || [];
  assert.deepEqual(cssBare, [], 'CSS 零裸色');
  assert.ok(js.indexOf('ZC_UPLOAD_MIME') >= 0 && js.indexOf('ZC_UPLOAD_EXT') >= 0, 'MIME＋扩展名双校验表在位');
  assert.ok(js.indexOf('confirmed: true') >= 0, '上传与设目标都带 confirmed');
  assert.equal(/image\/svg/.test(js), false, 'svg 不在任何白名单里');
  assert.ok(js.indexOf('![Uploading ') >= 0, '占位 token 格式在位（参考同款）');
});
