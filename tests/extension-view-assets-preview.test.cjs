'use strict';
/* tests/extension-view-assets-preview.test.cjs —— 预览与详情模块（界面分册 §14–§16）的离线回归。
 * 被测分片：src/assets-view/70-thumbs.js（缩略图管线）、80-lightbox.js（预览浮层）、
 * 65-detail.js（详情栏与引用）、16-i18n-preview.js（文案）；经产物页在 vm 夹具里整页运行。
 * 只断言这三个模块自己的行为，不锁框架区与条目区的内部实现。
 * 工具应答形状照界面分册 §4.4：成功 {generation, state:"ok", …}，失败 {generation, state:"<错误码>", reason?}。 */

const assert = require('node:assert/strict');

const H = require('./helpers/assets-view-harness.cjs');
const { test, flush, PNG_1X1, T0, snap, asset, page, NO_SESSIONS, boot, callsOf, lastCall, setViewport } = H;

function imageAsset(i, overrides) {
  return asset(i, Object.assign({ type: 'image', mime: 'image/png', name: 'pic-' + i + '.png' }, overrides || {}));
}
function thumbOk() {
  return { generation: 7, state: 'ok', mode: 'thumbnail', data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 640, height: 400 };
}
function previewOk(mode, extra) {
  return Object.assign({ generation: 7, state: 'ok', mode }, extra || {});
}
function mediaOf(view, id) {
  return view.doc.querySelectorAll('[data-sa-id="' + id + '"] .sa-thumb-media')[0] || null;
}
function cardOf(view, id) {
  return view.doc.querySelectorAll('[data-sa-id="' + id + '"]')[0] || null;
}
function listTools(items, extra) {
  return Object.assign({
    assets_snapshot: () => snap(),
    assets_list: () => page(items),
    assets_sessions: () => NO_SESSIONS,
  }, extra || {});
}
const LB_BODY = '#sa-lb-body';

/* ======================================================================
 * §14 缩略图管线
 * ====================================================================== */
test('缩略图只发给图片、可用、有内容的资源；SVG 按工具失败原因占位，不可用资源给「原文件不可用」', async () => {
  const items = [
    imageAsset(0),
    imageAsset(1, { mime: 'image/svg+xml', name: 'logo.svg' }),
    imageAsset(2, { availability: 'missing', name: 'gone.png' }),
    asset(3, { type: 'document', mime: 'text/markdown', name: 'notes-3.md' }),
  ];
  const view = await boot(listTools(items, {
    assets_thumbnail: (input) => (input.assetId === 'a1'
      ? { generation: 7, state: 'unsupported_mime' }
      : thumbOk()),
  }));
  view.advance(16);
  await flush();
  const ids = callsOf(view, 'assets_thumbnail').map((call) => call.input.assetId).sort();
  assert.deepEqual(ids, ['a0', 'a1'], '只有可用图片发起缩略图');
  const img = mediaOf(view, 'a0').querySelector('img');
  assert.ok(img, '成功的图片落到卡片');
  assert.ok(/^blob:/.test(img.getAttribute('src')), '缩略图地址是本页建出的 blob:');
  assert.ok(mediaOf(view, 'a1').textContent.indexOf('暂不支持这种图片格式') >= 0, 'SVG 显示数据层给的原因');
  assert.ok(mediaOf(view, 'a2').textContent.indexOf('原文件不可用') >= 0, '不可用资源的占位带原因');
  assert.ok(mediaOf(view, 'a2').querySelectorAll('svg').length === 1, '不可用占位是警示图标');
  assert.equal(mediaOf(view, 'a3').textContent, 'MD', '其余类型是类型图标 + 扩展名，不带原因');
  view.advance(64);
  await flush();
  assert.equal(callsOf(view, 'assets_thumbnail').length, 2, '占位与缓存命中不重复调用');
});

test('缩略图失败按 state 短记不重试：不支持格式 / 过大 / 无权限 / 暂不可用各有其文案', async () => {
  const items = [imageAsset(0), imageAsset(1), imageAsset(2), imageAsset(3)];
  const states = { a0: 'unsupported_mime', a1: 'too_large', a2: 'denied', a3: 'unavailable' };
  const view = await boot(listTools(items, {
    assets_thumbnail: (input) => ({ generation: 7, state: states[input.assetId] }),
  }));
  view.advance(16);
  await flush();
  assert.ok(mediaOf(view, 'a0').textContent.indexOf('暂不支持这种图片格式') >= 0);
  // 工具回 too_large 是原图过大（超过缩略图源上限或像素上限）：说「图片过大」，与预览的「文件过大，无法预览」同一个口径；
  // 「缩略图过大」留给页面侧编码降级之后仍超 128 KiB 的那种（下一个用例）
  assert.ok(mediaOf(view, 'a1').textContent.indexOf('图片过大') >= 0);
  assert.ok(mediaOf(view, 'a1').textContent.indexOf('缩略图过大') < 0);
  assert.ok(mediaOf(view, 'a2').textContent.indexOf('无权限') >= 0);
  assert.ok(mediaOf(view, 'a3').textContent.indexOf('缩略图暂不可用') >= 0);
  assert.equal(view.doc.querySelectorAll('.sa-thumb-img').length, 0, '失败没有任何图片落地');
  // 换个布局再回来：失败短记生效，同一页面生命周期内不重试
  view.click('[data-sa-set-layout="list"]');
  view.click('[data-sa-set-layout="grid"]');
  view.advance(32);
  await flush();
  assert.equal(callsOf(view, 'assets_thumbnail').length, 4, '失败结果不重试');
});

test('字节解不开不是「原文件不可用」：createImageBitmap 拒绝（DOMException）与 Image 回退的 onerror 都占位「无法解码这张图片」', async () => {
  // 真机取证（2026-12-06）：文件在、状态列写「可用」的卡片挂了「原文件不可用」——解码器抛的是 DOMException，
  // 不是字符串错误码，落进了「原文件不可用」的兜底。数据层只发四种位图的字节，解不开是内容的事，原文件在
  const broken = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => thumbOk() }), { decode: { bitmapFail: true } });
  broken.advance(16);
  await flush();
  const note = mediaOf(broken, 'a0').textContent;
  assert.ok(note.indexOf('无法解码这张图片') >= 0, '占位写解码失败：' + note);
  assert.ok(note.indexOf('原文件不可用') < 0, '不冒充原文件不可用：' + note);
  assert.equal(broken.doc.querySelectorAll('.sa-thumb-img').length, 0, '失败没有任何图片落地');
  assert.equal(broken.urls.created, 0, '解码失败不建对象地址');
  assert.equal(callsOf(broken, 'assets_thumbnail').length, 1, '解码失败同样短记不重试');
  // 宿主没有 createImageBitmap 时走 Image 加对象地址：onerror 也是「无法解码」，临时地址立刻回收
  const fallback = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => thumbOk() }), { decode: { noBitmap: true, imageFail: true } });
  fallback.advance(16);
  await flush();
  assert.ok(mediaOf(fallback, 'a0').textContent.indexOf('无法解码这张图片') >= 0, '回退路径同样写解码失败');
  assert.equal(fallback.urls.live.size, 0, '回退路径的临时对象地址已回收');
});

test('工具回 artifact_missing（列表之后文件没了）才占位「原文件不可用」', async () => {
  const view = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => ({ generation: 7, state: 'artifact_missing' }) }));
  view.advance(16);
  await flush();
  const note = mediaOf(view, 'a0').textContent;
  assert.ok(note.indexOf('原文件不可用') >= 0, '保存位置上没有文件：' + note);
  assert.ok(note.indexOf('无法解码') < 0, '不写成解码失败：' + note);
});

test('工具回包的 base64 不合法（契约外）：缩略图占位「缩略图暂不可用」、预览写「无法解码这张图片」，不抛没人接的拒绝', async () => {
  // 对抗审查（P3 第一轮）：浏览器的 atob 对非法字符抛错，而缩略图与预览都是在 Promise 回调里同步调它的——
  // 抛出去就是一条没人接的拒绝，卡片的占位也不更新。今天不可达（worker 的 base64 由标准库生成），补兜底。
  const bad = 'iVBORw0KGgo***not-base64***';
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const thumbs = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => Object.assign(thumbOk(), { data: bad }) }));
    thumbs.advance(32);
    await flush();
    const note = mediaOf(thumbs, 'a0').textContent;
    assert.ok(note.indexOf('缩略图暂不可用') >= 0, '缩略图按「暂不可用」占位：' + note);
    assert.equal(thumbs.urls.live.size, 0, '没有建出对象地址');

    const lightbox = await boot(listTools([imageAsset(1)], {
      assets_preview: () => previewOk('image', { data: bad, mime: 'image/png', sizeBytes: 64, width: 1280, height: 640 }),
    }));
    await openBy(lightbox, 'a1');
    const shown = lightbox.q(LB_BODY).textContent;
    assert.ok(shown.indexOf('无法解码这张图片') >= 0, '预览按解不开处理：' + shown);
    assert.equal(lightbox.urls.live.size, 0, '没有建出对象地址');
    assert.equal(lightbox.el('sa-lb-zoom-in').disabled, true, '没有图就没有缩放');
    assert.ok(lightbox.q(LB_BODY + ' [data-sa-action="lb-retry"]') !== null, '留重试');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
  assert.equal(unhandled, 0, '没有未处理的拒绝');
});

test('成功的缩略图走 320 长边与 WebP 0.85 一档；同一资源再挂载走缓存，地址不重建', async () => {
  const view = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => thumbOk() }));
  view.advance(16);
  await flush();
  assert.deepEqual(view.canvas.toBlobCalls, [{ type: 'image/webp', quality: 0.85, width: 320, height: 200 }]);
  const first = mediaOf(view, 'a0').querySelector('img').getAttribute('src');
  assert.equal(view.urls.live.size, 1);
  view.click('[data-sa-set-layout="list"]');
  view.click('[data-sa-set-layout="grid"]');
  view.advance(32);
  await flush();
  assert.equal(callsOf(view, 'assets_thumbnail').length, 1, '缓存命中不再调用');
  const img = mediaOf(view, 'a0').querySelector('img');
  assert.ok(img.getAttribute('src') === first, '同一个对象地址');
  assert.equal(view.urls.created, 1);
});

test('编码降级链：0.85@320 → 0.6@320 → 0.6@200，仍超 128 KiB 占位「缩略图过大」且不建对象地址', async () => {
  const view = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => thumbOk() }), { decode: { blobSize: 300 * 1024 } });
  view.advance(16);
  await flush();
  assert.deepEqual(view.canvas.toBlobCalls, [
    { type: 'image/webp', quality: 0.85, width: 320, height: 200 },
    { type: 'image/webp', quality: 0.6, width: 320, height: 200 },
    { type: 'image/webp', quality: 0.6, width: 200, height: 125 },
  ], '先降质量再降长边，质量保持 0.6');
  assert.ok(mediaOf(view, 'a0').textContent.indexOf('缩略图过大') >= 0);
  assert.equal(view.urls.live.size, 0, '过大时不保留任何对象地址');
});

test('缩略图并发至多 3、后挂载的先；行卸载后排队中的取消、在途回包只进缓存不落卡片', async () => {
  const pending = [];
  const view = await boot(listTools([0, 1, 2, 3, 4, 5].map((i) => imageAsset(i)), {
    assets_thumbnail: () => new Promise((resolve) => { pending.push(resolve); }),
  }));
  view.advance(16);
  await flush();
  assert.deepEqual(callsOf(view, 'assets_thumbnail').map((call) => call.input.assetId), ['a5', 'a4', 'a3'], '同一帧里后挂载的先发');
  pending[0](thumbOk());   // a5 完成 → 腾出名额给 a2
  await flush();
  assert.deepEqual(callsOf(view, 'assets_thumbnail').map((call) => call.input.assetId), ['a5', 'a4', 'a3', 'a2']);
  view.click('[data-sa-set-layout="list"]');   // 行全部卸载：排队中的取消
  assert.equal(view.mods.saThumbs.stats().queued, 0, '队列清空');
  const inFlight = pending.length;
  for (let i = 0; i < inFlight; i += 1) pending[i](thumbOk());   // 在途回包只进缓存
  await flush();
  assert.equal(callsOf(view, 'assets_thumbnail').length, 4, '卸载后不再发新请求');
  assert.equal(view.mods.saThumbs.stats().cached, 4, '回包进缓存');
  assert.equal(view.doc.querySelectorAll('.sa-thumb-img').length, 0, '列表布局没有卡片可落');
  view.click('[data-sa-set-layout="grid"]');
  view.advance(32);
  await flush();
  assert.deepEqual(callsOf(view, 'assets_thumbnail').map((call) => call.input.assetId).slice(4), ['a1', 'a0'], '只有没缓存的补发');
  assert.equal(pending.length, 6);
  for (let i = 4; i < pending.length; i += 1) pending[i](thumbOk());
  await flush();
  assert.equal(view.mods.saThumbs.stats().active, 0, '全部结算');
  const img = mediaOf(view, 'a5').querySelector('img');
  assert.ok(img, '重挂载后缓存里的图直接落卡片');
});

test('LRU 至多 240 张：挂载中的不淘汰，淘汰与 reset 时立刻回收对象地址', async () => {
  const view = await boot(listTools([imageAsset(0)], { assets_thumbnail: () => thumbOk() }));
  view.advance(16);
  await flush();
  const thumbs = view.mods.saThumbs;
  const revokedBefore = view.urls.revoked;
  for (let i = 0; i < 240; i += 1) thumbs.remember('k' + i, 'blob:k' + i);
  assert.equal(thumbs.stats().cached, 240, '缓存到上限');
  const has = (id) => Object.prototype.hasOwnProperty.call(thumbs.cache, id);
  assert.ok(has('a0'), '挂载中的图不被淘汰');
  assert.equal(view.urls.revoked - revokedBefore, 1, '挤出的一张立刻回收');
  thumbs.reset();
  assert.equal(thumbs.stats().cached, 0);
  assert.equal(view.urls.live.size, 0, 'reset 回收全部对象地址');
  assert.deepEqual(H.plain(thumbs.stats()), { active: 0, queued: 0, cached: 0, failed: 0 }, '队列与失败短记一并清空');
});

/* ======================================================================
 * §15 预览浮层
 * ====================================================================== */
function openBy(view, id) {
  view.dblclick('[data-sa-id="' + id + '"]');
  return flush();
}

test('图片预览：回包变对象地址进 img；切换与关闭都只保留一个地址并回收', async () => {
  const view = await boot(listTools([imageAsset(0), imageAsset(1)], {
    assets_preview: (input) => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1280, height: 640 }),
  }));
  await openBy(view, 'a0');
  assert.equal(view.el('sa-lightbox').hidden, false);
  const img = view.q(LB_BODY + ' .sa-preview-img');
  assert.ok(img, '原图进浮层');
  assert.ok(/^blob:/.test(img.getAttribute('src')));
  assert.equal(view.urls.live.size, 1, '同一时刻只有一个对象地址');
  assert.ok(view.el('sa-lb-name').textContent.indexOf('pic-0.png') === 0);
  assert.ok(view.el('sa-lb-sub').textContent.indexOf('第 1 / 2 项') >= 0);
  view.key(LB_BODY, 'ArrowRight');
  await flush();
  assert.ok(view.el('sa-lb-name').textContent.indexOf('pic-1.png') >= 0, '→ 切到下一项');
  assert.equal(view.urls.live.size, 1, '旧地址已回收');
  view.click('#sa-lb-close');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, true);
  assert.equal(view.urls.live.size, 0, '关闭即回收');
  assert.ok(view.mods.saLightbox.data === null, '关闭后不保留回包内容（零残留）');
  assert.ok(view.doc.activeElement === cardOf(view, 'a0'), '焦点回到打开时的触发条目');
});

test('缩放：按钮步进 0.25、滚轮步进 0.1、「适应」与 0 回 1 倍，边界 0.5–3 截断并置灰', async () => {
  const view = await boot(listTools([imageAsset(0)], {
    assets_preview: () => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1280, height: 640 }),
  }));
  await openBy(view, 'a0');
  const zoom = () => view.el('sa-lb-zoom').textContent;
  assert.equal(zoom(), '100%');
  view.click('#sa-lb-zoom-in');
  assert.equal(zoom(), '125%', '按钮步进 0.25');
  view.key(LB_BODY, '+');
  assert.equal(zoom(), '150%');
  view.node(LB_BODY).fire('wheel', { deltaY: -100 });
  assert.equal(zoom(), '160%', '滚轮步进 0.1');
  view.node(LB_BODY).fire('wheel', { deltaY: 100 });
  view.key(LB_BODY, '-');
  assert.equal(zoom(), '125%');
  view.click('#sa-lb-zoom-out');
  assert.equal(zoom(), '100%');
  view.key(LB_BODY, '0');
  assert.equal(zoom(), '100%', '0 键适应');
  for (let i = 0; i < 12; i += 1) view.click('#sa-lb-zoom-in');
  assert.equal(zoom(), '300%', '放大到上限');
  assert.equal(view.el('sa-lb-zoom-in').disabled, true, '上限置灰');
  for (let i = 0; i < 12; i += 1) view.click('#sa-lb-zoom-out');
  assert.equal(zoom(), '50%', '缩小到下限');
  assert.equal(view.el('sa-lb-zoom-out').disabled, true);
  view.click('#sa-lb-fit');
  assert.equal(zoom(), '100%', '「适应」回到 1 倍（与原型一致：只在非图片时置灰，1 倍下点击是无害的空操作）');
});

test('大于 1 倍时按住拖拽平移并走指针捕获；1 倍与文本模式不拖', async () => {
  const view = await boot(listTools([imageAsset(0), asset(1, { name: 'notes-1.md' })], {
    assets_preview: (input) => (input.mode === 'image'
      ? previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1280, height: 640 })
      : previewOk('text', { text: 'hello', truncated: false, sizeBytes: 5 })),
  }));
  await openBy(view, 'a0');
  const img = view.q(LB_BODY + ' .sa-preview-img');
  const body = view.el('sa-lb-body');
  body.fire('pointerdown', { clientX: 100, clientY: 100, pointerId: 7 });
  body.fire('pointermove', { clientX: 40, clientY: 80 });
  assert.equal(body.scrollLeft, 0, '1 倍不进入拖拽');
  assert.equal(body.scrollTop, 0);
  view.click('#sa-lb-zoom-in');
  img.fire('pointerdown', { clientX: 100, clientY: 100, pointerId: 7 });
  assert.equal(img.captured, 7, '指针捕获');
  assert.ok(img.classList.contains('sa-dragging'));
  img.fire('pointermove', { clientX: 40, clientY: 80 });
  assert.equal(body.scrollLeft, 60, '按住拖拽平移');
  assert.equal(body.scrollTop, 20);
  img.fire('pointerup', {});
  assert.ok(!img.classList.contains('sa-dragging'), '松开结束拖拽');
  assert.equal(body.scrollLeft, 60, '松开后不再跟随');
});

test('文本预览只经 textContent：100 行 / 200 列 / 64 KB 三种截断各有说明；HTML 源码只是文本', async () => {
  const line = 'x'.repeat(300);
  const raw = '<script>alert(1)</script>\n' + Array.from({ length: 150 }, () => line).join('\n');
  const view = await boot(listTools([asset(0, { type: 'document', mime: 'text/plain', name: 'notes-0.txt' })], {
    assets_preview: () => previewOk('text', { text: raw, truncated: true, sizeBytes: 500000 }),
  }));
  await openBy(view, 'a0');
  const body = view.el('sa-lb-body');
  assert.deepEqual(body.children.map((node) => node.className), ['sa-lb-note', 'sa-preview-text'], '说明 + pre，没有别的元素');
  const pre = body.children[1];
  const shown = pre.textContent.split('\n');
  assert.equal(shown.length, 100, '截到前 100 行');
  assert.equal(shown[1].length, 200, '每行截到前 200 列');
  assert.ok(pre.textContent.indexOf('<script>alert(1)</script>') >= 0, 'HTML 源码原样可见');
  const note = body.children[0].textContent;
  assert.ok(note.indexOf('仅显示前 100 行') >= 0, '行截断说明');
  assert.ok(note.indexOf('每行只显示前 200 列') >= 0, '列截断说明');
  assert.ok(note.indexOf('内容较长，只显示前 64 KB') >= 0, 'truncated 说明');
});

test('CSV 按字段截到 20 列并有说明；不足时不出列说明', async () => {
  const wideRow = Array.from({ length: 30 }, (_, i) => 'v' + i).join(',');
  const longField = 'single-field-longer-than-twenty-chars';
  const raw = 'a,b,c\n' + wideRow + '\n' + longField;
  const view = await boot(listTools([asset(0, { type: 'spreadsheet', mime: 'text/csv', name: 'table.csv' })], {
    assets_preview: () => previewOk('text', { text: raw, truncated: false, sizeBytes: raw.length }),
  }));
  await openBy(view, 'a0');
  const pre = view.q(LB_BODY + ' .sa-preview-text');
  const rows = pre.textContent.split('\n');
  assert.equal(rows[1].split(',').length, 20, 'CSV 行截到前 20 个字段');
  assert.equal(rows[0], 'a,b,c', '字段不足的行原样保留');
  assert.equal(rows[2], longField, '字段不足的整行不被按字符截断');
  const note = view.q(LB_BODY + ' .sa-lb-note');
  assert.ok(note.textContent.indexOf('每行只显示前 20 列') >= 0);
  assert.ok(note.textContent.indexOf('64 KB') < 0, '没有截字节就不说明');
  // 没有任何一行超过 20 个字段时，不得谎报「截断了列」
  const quiet = await boot(listTools([asset(0, { type: 'spreadsheet', mime: 'text/csv', name: 'table.csv' })], {
    assets_preview: () => previewOk('text', { text: raw.replace(wideRow + '\n', ''), truncated: false, sizeBytes: raw.length }),
  }));
  await openBy(quiet, 'a0');
  assert.ok(quiet.q(LB_BODY + ' .sa-lb-note') === null, '列数都没超限就没有列截断说明');
  assert.equal(quiet.q(LB_BODY + ' .sa-preview-text').textContent.split('\n')[1], longField);
});

test('预览失败按 state 给原因并给「重试」；重试恢复展示', async () => {
  const okText = () => previewOk('text', { text: 'recovered', truncated: false, sizeBytes: 9 });
  const tools = listTools([asset(0)], { assets_preview: () => ({ generation: 7, state: 'denied' }) });
  const view = await boot(tools);
  await openBy(view, 'a0');
  assert.ok(view.q(LB_BODY).textContent.indexOf('无权限读取原文件') >= 0, 'state: denied → 原因文案');
  const retry = view.q(LB_BODY + ' [data-sa-action="lb-retry"]');
  assert.ok(retry, '失败态有重试');
  view.tool('assets_preview', okText);
  retry.fire('click', {});
  await flush();
  assert.equal(callsOf(view, 'assets_preview').length, 2, '重试重新调用');
  assert.equal(view.q(LB_BODY + ' .sa-preview-text').textContent, 'recovered');
});

test('预览图解不开（img 触发 error）写「无法解码这张图片」，不冒充「原文件不可用」；对象地址立刻回收，重试可恢复', async () => {
  // 回包是工具核过魔数的字节：解不开是内容的事。真机取证（2026-12-06）：这里原先落到「原文件不可用」
  const okImage = () => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1280, height: 640 });
  const view = await boot(listTools([imageAsset(0)], { assets_preview: okImage }));
  await openBy(view, 'a0');
  const img = view.q(LB_BODY + ' .sa-preview-img');
  assert.ok(img !== null && view.urls.live.size === 1, '先建出一个对象地址');
  assert.equal(view.el('sa-lb-zoom-in').disabled, false, '图还在时缩放可用（前置）');
  img.fire('error');
  const shown = view.q(LB_BODY).textContent;
  assert.ok(shown.indexOf('无法解码这张图片') >= 0, '状态提示写解码失败：' + shown);
  assert.ok(shown.indexOf('原文件不可用') < 0, '不冒充原文件不可用：' + shown);
  assert.equal(view.urls.live.size, 0, '解不开的图的对象地址立刻回收');
  assert.equal(view.q(LB_BODY + ' .sa-preview-img'), null, '失败的图片不留节点');
  assert.equal(view.el('sa-lb-zoom-in').disabled, true, '图没了，缩放按钮置灰');
  assert.equal(view.el('sa-lb-zoom-out').disabled, true);
  assert.equal(view.el('sa-lb-fit').disabled, true);
  const retry = view.q(LB_BODY + ' [data-sa-action="lb-retry"]');
  assert.ok(retry, '解码失败也留重试');
  retry.fire('click', {});
  await flush();
  assert.ok(view.q(LB_BODY + ' .sa-preview-img') !== null, '重试后图片重新落地');
  assert.equal(callsOf(view, 'assets_preview').length, 2, '重试重新调用');
});

test('文件头完好、数据坏的图片：<img> 照样派发 load（真机行为），预览在 load 之后拿这张已解码的图铸位图探一次，拒绝就写「无法解码这张图片」', async () => {
  // 真机取证（2026-12-06，corrupt-image.png）：这种图 <img> 派发的是 load、不是 error（naturalWidth 取自文件头），
  // img.decode() 一直不结算；只认 error 的预览成了一片空白、缩放工具栏照常可用。同一份字节 createImageBitmap 是拒绝的
  const okImage = () => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 400, height: 100 });
  const blank = await boot(listTools([imageAsset(0)], { assets_preview: okImage }), { decode: { imageBlank: true } });
  await openBy(blank, 'a0');
  const img = blank.q(LB_BODY + ' .sa-preview-img');
  assert.ok(img !== null && blank.urls.live.size === 1, '先建出图片节点与一个对象地址');
  assert.equal(blank.el('sa-lb-zoom-in').disabled, false, '图还在时缩放可用（前置）');
  img.setGeometry({ naturalWidth: 400, naturalHeight: 100 });
  img.fire('load');
  await flush();
  const shown = blank.q(LB_BODY).textContent;
  assert.ok(shown.indexOf('无法解码这张图片') >= 0, '状态提示写解码失败：' + shown);
  assert.ok(shown.indexOf('原文件不可用') < 0, '不冒充原文件不可用：' + shown);
  assert.equal(blank.urls.live.size, 0, '解不开的图的对象地址立刻回收');
  assert.equal(blank.q(LB_BODY + ' .sa-preview-img'), null, '失败的图片不留节点');
  assert.equal(blank.q(LB_BODY + ' [data-sa-action="lb-retry"]') !== null, true, '留重试');
  // 工具栏跟着内容走：探针拒绝之前图「已加载」、缩放可用，拒绝之后地址回收，三个按钮都置灰
  assert.equal(blank.el('sa-lb-zoom-in').disabled, true, '探针拒绝之后缩放按钮置灰');
  assert.equal(blank.el('sa-lb-zoom-out').disabled, true);
  assert.equal(blank.el('sa-lb-fit').disabled, true, '「适应」置灰');
  // 解得开的图：load 之前不探、load 之后探一次，探的就是这张 <img>（不把字节重新解码）；铸出的位图随手关掉，预览照常
  const bitmaps = [];
  const fine = await boot(listTools([imageAsset(0)], { assets_preview: okImage }), {
    decode: { bitmapGate: (source) => new Promise((resolve) => { bitmaps.push({ source, resolve }); }) },
  });
  await openBy(fine, 'a0');
  const ok = fine.q(LB_BODY + ' .sa-preview-img');
  assert.equal(bitmaps.length, 0, 'load 之前不探');
  ok.fire('load');
  await flush();
  const probe = bitmaps[0];
  assert.equal(bitmaps.length, 1, 'load 之后探一次');
  assert.equal(probe.source, ok, '探的是这张已解码的 <img>');
  const bitmap = { closed: false, close() { this.closed = true; } };
  probe.resolve(bitmap);
  await flush();
  assert.equal(bitmap.closed, true, '铸出来的位图随手关掉');
  assert.equal(fine.q(LB_BODY + ' .sa-preview-img'), ok, '解得开的图不被探针误伤');
  assert.equal(fine.urls.live.size, 1, '图片的对象地址还在');
  // 浮层关掉之后探针才拒绝：不改动已关闭的浮层
  const rejects = [];
  const late = await boot(listTools([imageAsset(0)], { assets_preview: okImage }), {
    decode: { bitmapGate: () => new Promise((resolve, reject) => { rejects.push(reject); }) },
  });
  await openBy(late, 'a0');
  late.q(LB_BODY + ' .sa-preview-img').fire('load');
  await flush();
  assert.equal(rejects.length, 1);
  late.click('#sa-lb-close');
  await flush();
  assert.equal(late.el('sa-lightbox').hidden, true, '浮层已关');
  rejects[0](new DOMException('The source image could not be decoded.', 'InvalidStateError'));
  await flush();
  assert.equal(late.el('sa-lightbox').hidden, true, '迟到的拒绝不会把浮层重新打开');
  assert.ok(late.q(LB_BODY).textContent.indexOf('无法解码这张图片') < 0, '迟到的拒绝不往已关闭的浮层里写状态');
  // 宿主没有 createImageBitmap：不探，维持只认 error，图照常留着
  const old = await boot(listTools([imageAsset(0)], { assets_preview: okImage }), { decode: { noBitmap: true, imageBlank: true } });
  await openBy(old, 'a0');
  const kept = old.q(LB_BODY + ' .sa-preview-img');
  assert.ok(kept !== null, '图先进浮层');
  kept.fire('load');
  await flush();
  assert.equal(old.q(LB_BODY + ' .sa-preview-img'), kept, '没有探针时 load 之后图还在');
  assert.equal(old.urls.live.size, 1, '对象地址没有被回收');
});

test('其余类型是文件属性预览：类型、大小、尺寸与一句说明，不调工具', async () => {
  const view = await boot(listTools([asset(0, { type: 'document', mime: 'application/pdf', name: 'doc.pdf', sizeBytes: 2048, dimensions: { width: 800, height: 600 } })]));
  await openBy(view, 'a0');
  const text = view.q(LB_BODY).textContent;
  assert.ok(text.indexOf('文件属性预览') >= 0);
  assert.ok(text.indexOf('此类文件暂不支持在线预览') >= 0);
  assert.ok(text.indexOf('文档') >= 0, '类型');
  assert.ok(text.indexOf('2.0 KB') >= 0, '大小');
  assert.ok(text.indexOf('800 × 600') >= 0, '尺寸');
  assert.equal(callsOf(view, 'assets_preview').length, 0, '属性来自列表投影，不发请求');
  assert.equal(view.el('sa-lb-zoom-in').disabled, true, '缩放控件不可用');
});

test('前后切换只在已加载条目里可预览的之间移动、到头置灰；不可用资源打不开预览', async () => {
  const items = [
    imageAsset(0),
    asset(1, { name: 'notes-1.md' }),
    asset(2, { type: 'document', mime: 'application/pdf', name: 'doc.pdf' }),
    imageAsset(3, { mime: 'image/svg+xml', name: 'logo.svg' }),
    imageAsset(4, { availability: 'missing', name: 'gone.png' }),
  ];
  const view = await boot(listTools(items, {
    assets_preview: (input) => (input.mode === 'image'
      ? previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 64, height: 64 })
      : previewOk('text', { text: 'text', truncated: false, sizeBytes: 4 })),
  }));
  await openBy(view, 'a0');
  assert.equal(view.el('sa-lb-prev').disabled, true, '到头置灰');
  assert.ok(view.el('sa-lb-sub').textContent.indexOf('第 1 / 4 项') >= 0, '不可用的图片不在序列里');
  for (let i = 0; i < 3; i += 1) {
    view.click('#sa-lb-next');
    await flush();
  }
  assert.ok(view.el('sa-lb-name').textContent.indexOf('logo.svg') >= 0, 'SVG 按属性预览也可切换到');
  assert.equal(view.el('sa-lb-next').disabled, true, '末尾置灰');
  view.click('#sa-lb-next');
  assert.ok(view.el('sa-lb-name').textContent.indexOf('logo.svg') >= 0, '到头再点不动');
  const open = view.mods.saLightbox;
  open.close();
  open.open(view.mods.saItems.find('a4'), null);
  assert.equal(open.isOpen(), false, '不可用资源不能打开预览');
  view.dblclick('[data-sa-id="a4"]');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, true, '入口同样拒绝并给提示');
  assert.equal(view.el('sa-toast').hidden, false);
});

test('键盘：Esc 关、Tab 在浮层内循环、关闭后焦点回触发元素', async () => {
  const view = await boot(listTools([imageAsset(0)], {
    assets_preview: () => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 64, height: 64 }),
  }));
  await openBy(view, 'a0');
  assert.equal(view.doc.activeElement.id, 'sa-lb-close', '打开后焦点进入浮层');
  const root = view.el('sa-lightbox');
  root.fire('keydown', { key: 'Tab' });
  assert.ok(view.doc.activeElement === view.el('sa-lb-body'), 'Tab 循环到下一个');
  root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.ok(view.doc.activeElement === view.el('sa-lb-close'), 'Tab 离开首项则回到首项');
  view.doc.activeElement = root;
  root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.ok(view.doc.activeElement === view.el('sa-lb-copy'), '反向循环到最后一项');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(view.el('sa-lightbox').hidden, true, 'Esc 关闭');
  assert.ok(view.doc.activeElement === cardOf(view, 'a0'), '焦点回到触发条目');
});

test('焦点圈：在浮层里点到置灰按钮、标题这类不可聚焦的地方，或聚焦的「重试」被换掉——焦点不出浮层，Esc 照常关闭', async () => {
  // 真机取证（2026-12-06，后台窗口与焦点仿真两种模式一致）：这三条路都让焦点落到 body，之后 Esc、方向键全失灵——
  // 浮层的键盘只在浮层根上监听。浏览器对失焦的元素派发 focusout（relatedTarget 为空）
  const view = await boot(listTools([imageAsset(0)], { assets_preview: () => ({ generation: 7, state: 'denied' }) }));
  await openBy(view, 'a0');
  const close = view.el('sa-lb-close');
  const body = view.el('sa-lb-body');
  const root = view.el('sa-lightbox');
  assert.ok(view.doc.activeElement === close, '前置：打开后焦点在关闭按钮');
  view.doc.body.focus();                                     // 点置灰按钮 / 点标题：焦点落到 body
  assert.ok(view.doc.activeElement === close, '焦点拉回原处（关闭按钮）');
  view.el('sa-lb-copy').focus();
  view.doc.body.focus();
  assert.ok(view.doc.activeElement === view.el('sa-lb-copy'), '回到浮层里上次聚焦的那个元素');
  // 点「重试」：按钮随即被状态提示换掉，被移除时派发 focusout——回不到按钮上，就落到内容区
  const retry = view.q(LB_BODY + ' [data-sa-action="lb-retry"]');
  assert.ok(retry, '失败态有重试');
  retry.focus();
  retry.fire('click', {});
  await flush();
  assert.ok(view.doc.activeElement === body, '聚焦的「重试」被移除后焦点落在内容区');
  // 引擎不派发 focusout 的情形：焦点无声地掉了，状态提示换完内容区之后也要补回来
  const again = view.q(LB_BODY + ' [data-sa-action="lb-retry"]');
  assert.ok(again, '工具回包没变，仍是失败态');
  again.focus();
  view.doc.activeElement = view.doc.body;
  again.fire('click', {});
  await flush();
  assert.ok(view.doc.activeElement === body, '换完内容区之后焦点补回内容区');
  // 焦点是去了别的文档 / 窗口（点了视图外面）：不拦
  view.doc.focused = false;
  close.focus();
  view.doc.body.focus();
  assert.ok(view.doc.activeElement === view.doc.body, '页面没有焦点时不往回拉');
  view.q(LB_BODY + ' [data-sa-action="lb-retry"]').fire('click', {});   // 这时换内容区：也不动焦点
  await flush();
  assert.ok(view.doc.activeElement === view.doc.body, '页面没有焦点时换内容区也不抢焦点');
  view.doc.focused = true;
  // 焦点被带到浮层外面的某个元素上（relatedTarget 在浮层外）：照样拉回
  close.focus();
  view.el('sa-search').focus();
  assert.ok(view.doc.activeElement === close, '拉回浮层里');
  // 浮层里挪动（Tab 循环）不干扰：relatedTarget 还在浮层里
  body.focus();
  assert.ok(view.doc.activeElement === body, '浮层内部挪动照常');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(root.hidden, true, '拉回来之后键盘照常：Esc 关闭');
  assert.ok(view.doc.activeElement === cardOf(view, 'a0'), '关闭时焦点回触发条目，不被拦');
  view.dispose();
  assert.equal((root.listeners.focusout || []).length, 0, 'dispose 后不留监听');
});

test('从详情缩略图打开预览（缩略图是个 div，聚焦不了）：关闭后焦点退到详情的关闭按钮，不掉到 body', async () => {
  const view = await boot(listTools([imageAsset(0)], {
    assets_preview: () => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 64, height: 64 }),
  }));
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  const thumb = view.doc.querySelectorAll('#sa-detail .sa-detail-thumb')[0];
  assert.ok(thumb.getAttribute('data-sa-action') === 'preview', '详情缩略图是预览入口');
  assert.ok(thumb.focusable() === false, '它没有 tabindex：真浏览器里聚焦不了');
  view.click('#sa-detail .sa-detail-thumb');
  await flush();
  assert.ok(view.el('sa-lightbox').hidden === false, '预览打开');
  assert.ok(view.doc.activeElement === view.el('sa-lb-close'), '焦点进入浮层');
  view.click('#sa-lb-close');
  await flush();
  assert.ok(view.el('sa-lightbox').hidden === true, '关闭按钮关掉预览');
  assert.ok(view.doc.activeElement === view.el('sa-detail-close'), '焦点退到详情的关闭按钮');
  // 从详情里的按钮打开：关闭后回到那个按钮
  const button = view.doc.querySelectorAll('#sa-detail button[data-sa-action="preview"]')[0];
  button.focus();
  view.click('#sa-detail button[data-sa-action="preview"]');
  await flush();
  assert.ok(view.el('sa-lightbox').hidden === false, '再次打开');
  view.el('sa-lightbox').fire('keydown', { key: 'Escape' });
  assert.ok(view.doc.activeElement === button, '焦点回到触发它的按钮');
  // 浮层开着时触发元素被重画掉（换语言会重建详情内容）：关闭时不抛错，焦点仍落在详情里
  view.click('#sa-detail button[data-sa-action="preview"]');
  await flush();
  const gone = view.doc.querySelectorAll('#sa-detail button[data-sa-action="preview"]')[0];
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.ok(view.el('sa-lightbox').hidden === false, '换语言不关浮层');
  assert.ok(gone.isConnected === false, '旧的预览按钮已被重画掉');
  view.el('sa-lightbox').fire('keydown', { key: 'Escape' });
  assert.ok(view.el('sa-lightbox').hidden === true, 'Esc 关闭');
  assert.ok(view.doc.activeElement === view.el('sa-detail-close'), '触发元素不在了：焦点退到详情的关闭按钮');
  view.setContext({ locale: 'zh-CN' });
});

test('语言切换即时重画浮层文案，不重新调工具', async () => {
  const view = await boot(listTools([asset(0, { type: 'document', mime: 'text/plain', name: 'notes-0.txt' })], {
    assets_preview: () => previewOk('text', { text: Array.from({ length: 120 }, () => 'y'.repeat(300)).join('\n'), truncated: true, sizeBytes: 99999 }),
  }));
  await openBy(view, 'a0');
  assert.ok(view.q(LB_BODY + ' .sa-lb-note').textContent.indexOf('仅显示前 100 行') >= 0);
  view.setContext({ locale: 'en-US' });
  const note = view.q(LB_BODY + ' .sa-lb-note').textContent;
  assert.ok(note.indexOf('Showing the first 100 lines') >= 0, '说明换成英文');
  assert.ok(note.indexOf('Each line shows its first 200 columns') >= 0);
  assert.equal(callsOf(view, 'assets_preview').length, 1, '不重新调用工具');
  assert.equal(view.el('sa-lb-copy-label').textContent, 'Copy file name');
});

async function clipboardView(opts) {
  const view = await boot(listTools([imageAsset(0)], {
    assets_preview: () => previewOk('image', { data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 64, height: 64 }),
  }), opts);
  await openBy(view, 'a0');
  return view;
}

test('复制文件名：成功提示已复制；剪贴板不可用走 textarea 兜底；都不行明确提示', async () => {
  const ok = await clipboardView();
  ok.click('#sa-lb-copy');
  await flush();
  assert.equal(ok.el('sa-toast').hidden, false);
  assert.equal(ok.el('sa-toast').textContent, '已复制文件名');

  const fallback = await clipboardView({ decode: { clipboardFail: true } });
  fallback.click('#sa-lb-copy');
  await flush();
  assert.equal(fallback.doc.execCommandCalls, 1, '退回临时 textarea + execCommand');
  assert.equal(fallback.el('sa-toast').textContent, '已复制文件名', '兜底成功也是真成功');

  const none = await clipboardView({ decode: { clipboardFail: true } });
  none.doc.execCommandResult = false;
  none.click('#sa-lb-copy');
  await flush();
  assert.equal(none.doc.execCommandCalls, 1);
  assert.equal(none.el('sa-toast').textContent, '剪贴板不可用', '不展示假成功');
});

/* ======================================================================
 * §16 详情栏、引用与动作
 * ====================================================================== */
const REF_PAGE1 = [{ sessionId: 's1', sessionTitle: 'Session One', time: T0, agentRole: 'reviewer', archived: true, inherited: true }];
function refTools(items, extra) {
  return listTools(items, Object.assign({ assets_references: () => ({ generation: 7, items: REF_PAGE1, nextCursor: null }) }, extra || {}));
}

test('详情栏结构：缩略图、名称、类型与来源、属性表、动作区与说明行；P3 不渲染文件动作', async () => {
  const view = await boot(refTools([asset(0, { type: 'document', mime: 'text/markdown' }), asset(1, { availability: 'missing' })]));
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-detail').hidden, false);
  assert.equal(view.doc.querySelectorAll('.sa-detail-name')[0].textContent, 'notes-0.md');
  assert.ok(view.doc.querySelectorAll('.sa-detail-sub')[0].textContent.indexOf('文档 · 用户上传') >= 0);
  const keys = view.qa('#sa-detail-body .sa-prop dt').map((node) => node.textContent);
  assert.deepEqual(keys, ['大小', '状态', '完整性', '时间', '引用']);
  const values = view.qa('#sa-detail-body .sa-prop dd').map((node) => node.textContent);
  assert.deepEqual(values, ['1000 B', '可用', '历史快照', values[3], '1 次']);
  assert.ok(values[3].indexOf(':') >= 0, '时间取自 lastSeenAt');
  const actions = view.qa('.sa-detail-actions [data-sa-action]').map((node) => node.getAttribute('data-sa-action'));
  assert.deepEqual(actions, ['preview', 'copy-name', 'scope-session'], 'P3 只渲染能用的动作');
  const previewBtn = view.q('.sa-detail-actions [data-sa-action="preview"]');
  assert.equal(previewBtn.disabled, false, '可预览资源的主按钮可用');
  assert.ok(view.q('.sa-detail-actions .sa-detail-note').textContent.indexOf('文件操作（打开、定位、另存为）将在后续版本提供') >= 0);
  assert.equal(view.doc.body.textContent.indexOf('打开原文件') < 0, true, '不摆假按钮');
  const thumb = view.q('#sa-detail-body [data-sa-action="preview"]');
  assert.ok(thumb, '缩略图位可点开预览');
  thumb.fire('click', {});
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false, '详情缩略图打开预览');
  view.mods.saLightbox.close();
  // capabilities.preview 为假（宿主不支持预览）时主按钮也要禁用，且不误标「原文件不可用」
  const capped = await boot(refTools([asset(0, { type: 'document', mime: 'text/markdown' })], {
    assets_snapshot: () => snap({ capabilities: { actions: false, preview: false, manualScope: true } }),
    assets_list: () => page([asset(0, { type: 'document', mime: 'text/markdown' })]),
  }));
  setViewport(capped, 1280);
  capped.click('[data-sa-id="a0"]');
  await flush();
  const cappedBtn = capped.q('.sa-detail-actions [data-sa-action="preview"]');
  assert.equal(cappedBtn.disabled, true, '能力位为假时预览按钮禁用');
  assert.equal(cappedBtn.title, '快速预览', '禁用原因不指向资源本身');
});

test('详情栏：不可用资源预览按钮置灰给原因、缩略图给警示占位；会话范围给「所属项目」', async () => {
  const view = await boot(refTools([asset(0, { availability: 'missing', name: 'gone.md' })], {
    assets_snapshot: () => snap({ scope: { kind: 'session', label: 'S1', sessions: 1, membersComplete: true } }),
    assets_list: () => page([asset(0, { availability: 'missing', name: 'gone.md' })]),
  }));
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  const previewBtn = view.q('.sa-detail-actions [data-sa-action="preview"]');
  assert.equal(previewBtn.disabled, true);
  assert.equal(previewBtn.title, '原文件不可用', '置灰给原因');
  const thumb = view.q('#sa-detail-body .sa-detail-thumb');
  assert.equal(thumb.getAttribute('data-sa-action'), null, '不可用不挂预览动作');
  assert.ok(thumb.textContent.indexOf('原文件不可用') >= 0, '详情缩略图占位带原因');
  const actions = view.qa('.sa-detail-actions [data-sa-action]').map((node) => node.getAttribute('data-sa-action'));
  assert.deepEqual(actions, ['preview', 'copy-name', 'scope-project'], '会话范围给「所属项目」');
});

test('引用列表：标题、时间与三种标记；「加载更多」带游标追加；项目范围的引用行可切会话', async () => {
  const view = await boot(refTools([asset(0)], {
    assets_references: (input) => (input.cursor
      ? { generation: 7, items: [{ sessionId: 's2', sessionTitle: 'Second', time: T0, archived: false }], nextCursor: null }
      : { generation: 7, items: REF_PAGE1, nextCursor: 'rc1' }),
  }));
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  const row = view.q('#sa-detail-reflist .sa-refrow');
  assert.ok(row.textContent.indexOf('Session One') >= 0, '会话标题');
  assert.ok(row.textContent.indexOf('—') < 0, '时间不是空值');
  for (const tag of ['已归档', '子代理', '继承自父会话']) assert.ok(row.textContent.indexOf(tag) >= 0, '标记：' + tag);
  assert.equal(row.getAttribute('data-sa-action'), 'scope-session', '项目范围可切到该会话');
  view.click('#sa-detail-refs [data-sa-action="refs-more"]');
  await flush();
  assert.equal(lastCall(view, 'assets_references').input.cursor, 'rc1', '分页带游标');
  assert.equal(view.qa('#sa-detail-reflist .sa-refrow').length, 2, '追加到列表');
  assert.equal(view.q('#sa-detail-refs [data-sa-action="refs-more"]'), null, '没有下一页就不出按钮');
});

test('语言切换重画详情与引用，但不重复取引用', async () => {
  const view = await boot(refTools([asset(0)]));
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(callsOf(view, 'assets_references').length, 1);
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.equal(callsOf(view, 'assets_references').length, 1, '语言切换不重取引用');
  assert.equal(view.doc.querySelectorAll('.sa-detail-name')[0].textContent, 'notes-0.md');
  const keys = view.qa('#sa-detail-body .sa-prop dt').map((node) => node.textContent);
  assert.deepEqual(keys, ['Size', 'State', 'Integrity', 'Time', 'References'], '属性表换英文');
});
