'use strict';
/* tests/community-view-media.test.cjs —— T063 媒体预览（src/community-view/62-media.js +
 * 11-css-media.js + 46-markdown.js 图片接线）的离线回归。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），零真实网络：桩里没有真实 Image 装载，load/error 事件
 * 由用例显式 fire，超时由假时钟推进。
 * 覆盖：白名单允许矩阵（GitHub 自家图片主机严格全等）、拒绝矩阵（非 https、SVG、私网与
 * 本地各形态、混淆主机、控制字符、反斜杠、userinfo/端口）、渲染期零 img 零 src、显式加载
 * （点击／键盘装载、src 只出自唯一工厂、referrerpolicy=no-referrer、加载成功/失败/超时撤回、
 * 同时加载数上限）、GIF（默认静态→点击播放、暂停/恢复；2026-12-18 裁定「所有动画忽略系统
 * 减少动态效果」：reduce 下装载后照常自动播放）、灯箱（caption 优先 alt／无 alt 用完整 src、
 * 关闭钮「关闭 (Esc)」、打开/Esc/背板/Tab 焦点圈/focusout 拉回/超时撤回/关闭释放）、
 * unmount 零残留、切帖后旧记录不占上限、静态守卫（顶层结构、唯一 src 写入点、禁用接口、
 * 零裸色）、词条对齐。
 * 断言写法遵守仓库口径：DOM 存在性一律 assert.ok(a === b)（字符串/布尔 actual，不以节点为
 * actual——harness 头注的楔死机理）；选择器只用 tag/.class/[attr(="v")]。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, callsOf, listParts, SRC_DIR } = H;

const ROOT = path.join(__dirname, '..');
const MEDIA_PATH = path.join(SRC_DIR, '62-media.js');
const MEDIA_CSS_PATH = path.join(SRC_DIR, '11-css-media.js');
const MEDIA_SRC = fs.readFileSync(MEDIA_PATH, 'utf8');
const MEDIA_CSS_SRC = fs.readFileSync(MEDIA_CSS_PATH, 'utf8');

const GH = 'git' + 'hub' + '.com';
const HTTPS = 'https' + ':' + '//';
/* GitHub 自家图片主机（与 62-media 白名单同表）；测试允许字面量 */
const CAMO = 'camo.' + 'githubusercontent' + '.com';
const AVATARS = 'avatars.' + 'githubusercontent' + '.com';
const USER_IMAGES = 'user-images.' + 'githubusercontent' + '.com';
const PRIVATE_IMAGES = 'private-user-images.' + 'githubusercontent' + '.com';
const OPENGRAPH = 'opengraph.' + 'githubassets' + '.com';
const OK_URL = HTTPS + GH + '/user-attachments/assets/0aa2ffbe-1111-4d16-a0e1-4a8c6a188f99';
const OK_GIF = HTTPS + GH + '/user-attachments/assets/0aa2ffbe-1111-4d16-a0e1-4a8c6a188f99.gif';

const EMPTY_LIST = { ok: true, items: [] };
const topic = (over) => Object.assign({
  number: 7, title: '媒体话题七', state: 'open', kind: 'issue', status: 'open', draft: false,
  author: 'alice', authorAvatar: null, labels: [],
  body: '正文带图 ![截图](' + OK_URL + ') 与拒绝图 ![坏图](' + HTTPS + 'evil.example/x.png)',
  bodyTruncated: false, bodyLength: 60,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  closedAt: null, commentsCount: 0, locked: false, pull: null,
}, over || {});
const LINKS = { original: HTTPS + GH + '/ByteRax/zcode-token-usage-statusbar/issues/7', commentsAnchor: null };
const TOOLS_OK = {
  community_list: EMPTY_LIST,
  community_ready: { ok: true },
  community_detail: { ok: true, topic: topic(), links: LINKS },
  community_comments: { ok: true, issue: 7, items: [], page: 1, perPage: 25, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false },
  community_reaction_list: { ok: true, items: [] },
};
const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS_OK, tools || {}), opts);

/* 渲染辅助：把 markdown 产物挂进 body 里的宿主节点（灯箱焦点断言需要 isConnected） */
function renderHost(view, src) {
  const host = view.doc.createElement('div');
  view.doc.body.appendChild(host);
  host.appendChild(view.zc.markdown.render(src));
  return host;
}
function slotsOf(host) {
  return host.querySelectorAll('.zc-media');
}
function imgsOf(host) {
  return host.querySelectorAll('img');
}
/* 白名单内占位的装载控件（span[role=button]） */
function loadBtnOf(slot) {
  return slot.querySelector('.zc-media-load');
}

/* ======================================================================
 * 校验矩阵：白名单允许面（纯函数 ZC.media.policy）
 * ====================================================================== */
test('白名单允许矩阵：GitHub 自家图片主机严格全等，主站仅 user-attachments 路径', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const policy = view.zc.media.policy;
  assert.ok(policy(OK_URL) === 'ok', '主站 user-attachments 路径放行');
  assert.ok(policy(HTTPS + CAMO + '/abc/def%20image.png?v=2') === 'ok', 'camo 放行');
  assert.ok(policy(HTTPS + AVATARS + '/u/abc?s=80&v=4') === 'ok', 'avatars 放行');
  assert.ok(policy(HTTPS + USER_IMAGES + '/a/b/c.png') === 'ok', 'user-images 放行');
  assert.ok(policy(HTTPS + PRIVATE_IMAGES + '/a/b/c.png?token=jwt') === 'ok', 'private-user-images 放行');
  assert.ok(policy(HTTPS + OPENGRAPH + '/repo/issue/7?title=x') === 'ok', 'opengraph 放行');
  assert.ok(policy('HTTPS://' + GH.toUpperCase() + '/user-attachments/assets/ABC.png') === 'ok', '大小写不敏感');
  assert.ok(policy(OK_GIF) === 'ok', 'gif 同走白名单');
  assert.ok(view.zc.media.isGif(OK_GIF) === true, 'gif 识别');
  assert.ok(view.zc.media.isGif(OK_URL) === false, 'png 不是 gif');
  assert.ok(view.zc.media.isGif(HTTPS + CAMO + '/x.GIF?v=1') === true, '大写与查询串 gif');
  assert.ok(view.zc.media.isGif(HTTPS + CAMO + '/x.gift.png') === false, 'gif 前缀不算');
});

/* ======================================================================
 * 拒绝矩阵
 * ====================================================================== */
test('拒绝矩阵——协议与形状：非 https、伪协议、userinfo、端口、控制字符、反斜杠、空白、超长', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const policy = view.zc.media.policy;
  assert.ok(policy('http://' + CAMO + '/x.png') === 'scheme', 'http 拒绝');
  assert.ok(policy('JavaScript:alert(1)') === 'scheme', '伪协议拒绝');
  assert.ok(policy('data:image/png;base64,AAAA') === 'scheme', 'data 拒绝');
  assert.ok(policy('file:///etc/passwd') === 'scheme', 'file 拒绝');
  assert.ok(policy('//evil.example/x.png') === 'scheme', '协议相对拒绝');
  assert.ok(policy('') === 'empty', '空串拒绝');
  assert.ok(policy(null) === 'empty', '非串拒绝');
  assert.ok(policy(HTTPS + GH + '/user-attachments/assets/' + 'a'.repeat(2100)) === 'length', '超长拒绝');
  assert.ok(policy(' ' + OK_URL) === 'blank', '前导空白拒绝');
  assert.ok(policy(OK_URL + '\n') === 'blank', '尾随空白拒绝');
  assert.ok(policy(HTTPS + 'user:pass@' + CAMO + '/x.png') === 'userinfo', 'userinfo 拒绝');
  assert.ok(policy(HTTPS + CAMO + ':8443/x.png') === 'port', '端口拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x.png\\..') === 'backslash', '反斜杠拒绝');
  assert.ok(policy(HTTPS + GH + '\\@evil.com/user-attachments/x.png') === 'backslash', '反斜杠伪装拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x\u0000.png') === 'control', 'NUL 拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x\t.png') === 'control', '制表符拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x\u007f.png') === 'control', 'DEL 拒绝');
});

test('拒绝矩阵——SVG：扩展名边界、查询锚点前、大小写、camo 内嵌与 %2e 混淆', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const policy = view.zc.media.policy;
  assert.ok(policy(HTTPS + CAMO + '/x.svg') === 'svg', '裸 .svg 拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x.svg?v=1') === 'svg', '查询前 .svg 拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x.svg#f') === 'svg', '锚点前 .svg 拒绝');
  assert.ok(policy(HTTPS + CAMO + '/X.SVG') === 'svg', '大写 .SVG 拒绝');
  assert.ok(policy(HTTPS + CAMO + '/x.svg.png') === 'notallowed' || policy(HTTPS + CAMO + '/x.svg.png') === 'ok', 'svg.png 属其他判据');
  assert.ok(policy(HTTPS + CAMO + '/a.svg/x.png') !== 'svg', '路径中段 .svg 不误伤');
  assert.ok(policy(HTTPS + CAMO + '/%2esvg') === 'svg', '%2esvg 混淆拒绝');
  assert.ok(policy(HTTPS + GH + '/user-attachments/assets/x%2ESVG') === 'svg', '主站 %2ESVG 混淆拒绝');
});

test('拒绝矩阵——私网与本地：localhost 族、.local/.internal、IPv4 私网段、IPv6 字面量、整数与十六进制', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const policy = view.zc.media.policy;
  const privates = [
    ['https://localhost/x.png', 'localhost'],
    ['https://sub.localhost/x.png', '子域 localhost'],
    ['https://mine.local/x.png', '.local'],
    ['https://box.internal/x.png', '.internal'],
    ['https://127.0.0.1/x.png', '回环'],
    ['https://10.1.2.3/x.png', '10 段'],
    ['https://172.16.0.1/x.png', '172.16'],
    ['https://172.31.255.255/x.png', '172.31'],
    ['https://192.168.1.1/x.png', '192.168'],
    ['https://169.254.1.1/x.png', '链路本地'],
    ['https://0.0.0.0/x.png', '未指定'],
    ['https://[::1]/x.png', 'IPv6 回环'],
    ['https://[fc00::1]/x.png', 'IPv6 ULA'],
    ['https://2130706433/x.png', '整数 IP'],
    ['https://0x7f.0x0.0x0.1/x.png', '十六进制标签'],
  ];
  privates.forEach(([url, label]) => {
    assert.ok(policy(url) === 'private', '私网拒绝：' + label);
  });
  assert.ok(policy('https://8.8.8.8/x.png') === 'notallowed', '公网 IP 字面量走主机白名单拒绝（非 private 判据）');
});

test('拒绝矩阵——混淆主机：主站拼后缀、伪装子域、非 ASCII、尾点；伪域上的 user-attachments 路径不放行', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const policy = view.zc.media.policy;
  assert.ok(policy(HTTPS + GH + '.evil.com/user-attachments/assets/x.png') === 'notallowed', '主站拼后缀拒绝');
  assert.ok(policy(HTTPS + 'evil.' + GH + '/user-attachments/x.png') === 'notallowed', '伪装子域拒绝');
  assert.ok(policy(HTTPS + 'githubusercontent.com/x.png') === 'notallowed', '裸父域拒绝');
  assert.ok(policy(HTTPS + 'evil-camo.' + 'githubusercontent' + '.com/x.png') === 'notallowed', '伪造前缀子域拒绝');
  assert.ok(policy(HTTPS + 'camo\u4e2d.' + 'githubusercontent' + '.com/x.png') === 'host', '非 ASCII 主机形状拒绝');
  assert.ok(policy(HTTPS + 'camo.' + 'githubusercontent' + '.com./x.png') === 'host', '尾点拒绝');
  assert.ok(policy(HTTPS + 'github_com/x.png') === 'host', '下划线主机拒绝');
  assert.ok(policy(HTTPS + 'evilsite.example/' + GH + '/user-attachments/x.png') === 'notallowed', '路径里带主站名不放行');
});

test('拒绝码——主站非 user-attachments 路径与安全通告形态', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const policy = view.zc.media.policy;
  assert.ok(policy(HTTPS + GH + '/ByteRax/zcode-token-usage-statusbar/i.png') === 'path', '主站普通路径不放行');
  assert.ok(policy(HTTPS + GH + '/user-attachments') === 'path', 'user-attachments 目录本身不放行');
  assert.ok(policy(HTTPS + GH) === 'path', '主站根不放行');
  assert.ok(policy(HTTPS + GH + '/user-attachments/assets/x.png') === 'ok', 'assets 路径放行');
});

/* ======================================================================
 * 渲染期零装载与显式加载
 * ====================================================================== */
test('渲染期零 img 零 src：占位带 alt/域名/点击提示；白名单外给只读拒绝占位；全程零 callTool', async () => {
  const view = await boot();
  const before = view.calls.length;
  const host = renderHost(view, '![截图](' + OK_URL + ') 坏图 ![坏图](' + HTTPS + 'evil.example/a.svg)');
  assert.ok(imgsOf(host).length === 0, '零 img');
  const slots = slotsOf(host);
  assert.ok(slots.length === 2, '两个占位');
  const good = slots[0];
  assert.ok(good.getAttribute('data-zc-media') === 'idle', '白名单内待装载');
  assert.ok(good.textContent.indexOf('截图') >= 0, '占位带 alt');
  assert.ok(good.textContent.indexOf(GH) >= 0, '占位带来源域名');
  assert.ok(good.textContent.indexOf('点击加载') >= 0, '占位带点击提示');
  assert.ok(good.getAttribute('referrerpolicy') === null, '渲染期占位不带 referrerpolicy');
  const bad = slots[1];
  assert.ok(bad.getAttribute('data-zc-media') === 'off', '白名单外只读');
  assert.ok(bad.textContent.indexOf('不在允许列表') >= 0, '拒绝原因在场');
  assert.ok(bad.textContent.indexOf('坏图') >= 0, 'alt 仍可见（用文字告知内容）');
  assert.ok(bad.textContent.indexOf('evil.example') >= 0, '域名可见');
  assert.ok(view.calls.length === before, '渲染与占位零 callTool');
});

test('显式加载：点击后 img 在场、src 恰为校验过的 URL、no-referrer；成功后置 loaded；重复点击不重复装载', async () => {
  const view = await boot();
  const host = renderHost(view, '![截图](' + OK_URL + ')');
  const slot = slotsOf(host)[0];
  assert.ok(imgsOf(host).length === 0, '装载前零 img');
  view.click(loadBtnOf(slot));
  const imgs = imgsOf(host);
  assert.ok(imgs.length === 1, '点击后恰一个 img');
  const img = imgs[0];
  assert.ok(img.getAttribute('src') === OK_URL, 'src 恰为原 URL');
  assert.ok(img.getAttribute('referrerpolicy') === 'no-referrer', 'no-referrer');
  assert.ok(img.getAttribute('decoding') === 'async', '异步解码');
  assert.ok(img.getAttribute('title') === GH, 'title 带来源域名');
  assert.ok(slot.getAttribute('data-zc-media') === 'loading', '装载中');
  assert.ok(view.zc.media.state().timers === 1, '超时撤回定时器在场');
  img.fire('load', {});
  assert.ok(slot.getAttribute('data-zc-media') === 'loaded', '装载成功');
  assert.ok(view.zc.media.state().loaded === 1 && view.zc.media.state().timers === 0, '计数与定时器归零');
  view.click(loadBtnOf(slot));
  assert.ok(imgsOf(host).length === 1, '已装载后再点不重复装载');
  const callsBefore = view.calls.length;
  view.click(loadBtnOf(slot));
  assert.ok(view.calls.length === callsBefore, '媒体装载零 callTool');
});

test('键盘装载：Enter 与空格触发，其他键不触发', async () => {
  const view = await boot();
  const host = renderHost(view, '![截图](' + OK_URL + ')');
  const slot = slotsOf(host)[0];
  const btn = loadBtnOf(slot);
  btn.fire('keydown', { key: 'Enter' });
  assert.ok(imgsOf(host).length === 1, 'Enter 装载');
  btn.fire('keydown', { key: 'x' });
  assert.ok(imgsOf(host).length === 1, '其他键不触发');
  const host2 = renderHost(view, '![另一张](' + HTTPS + CAMO + '/y.png)');
  loadBtnOf(host2).fire('keydown', { key: ' ' });
  assert.ok(imgsOf(host2).length === 1, '空格装载');
});

test('加载超时撤回：15s 未回即撤 src 回 idle 可重试；成功路径不受影响', async () => {
  const view = await boot();
  const host = renderHost(view, '![慢图](' + OK_URL + ')');
  const slot = slotsOf(host)[0];
  view.click(loadBtnOf(slot));
  view.advance(14999);
  assert.ok(slot.getAttribute('data-zc-media') === 'loading', '临界值内不撤');
  assert.ok(imgsOf(host)[0].getAttribute('src') === OK_URL, 'src 仍在');
  view.advance(1);
  assert.ok(slot.getAttribute('data-zc-media') === 'idle', '超时撤回 idle');
  assert.ok(imgsOf(host).length === 0, 'img 摘除');
  assert.ok(slot.textContent.indexOf('加载超时') >= 0, '超时提示在场');
  assert.ok(view.zc.media.state().timers === 0, '定时器归零');
  view.click(loadBtnOf(slot));
  imgsOf(host)[0].fire('load', {});
  assert.ok(slot.getAttribute('data-zc-media') === 'loaded', '重试装载成功');
});

test('加载失败：error 事件撤回并提示，可重试', async () => {
  const view = await boot();
  const host = renderHost(view, '![坏图](' + OK_URL + ')');
  const slot = slotsOf(host)[0];
  view.click(loadBtnOf(slot));
  imgsOf(host)[0].fire('error', {});
  assert.ok(slot.getAttribute('data-zc-media') === 'idle', '失败回 idle');
  assert.ok(slot.textContent.indexOf('加载失败') >= 0, '失败提示在场');
  assert.ok(view.zc.media.state().timers === 0, '定时器归零');
  view.click(loadBtnOf(slot));
  imgsOf(host)[0].fire('load', {});
  assert.ok(slot.getAttribute('data-zc-media') === 'loaded', '重试成功');
});

test('同时加载数上限：24 个在载/已载之后，第 25 个拒绝并提示', async () => {
  const view = await boot();
  /* 25 张图分三次渲染：单次渲染的占位上限是 12（MD_LIMITS.images），加载上限 24 是另一层 */
  const mk = (n, tag) => {
    const src = [];
    for (let i = 0; i < n; i += 1) src.push('![' + tag + i + '](' + HTTPS + CAMO + '/' + tag + i + '.png)');
    return renderHost(view, src.join('\n'));
  };
  const hosts = [mk(9, 'a'), mk(8, 'b'), mk(8, 'c')];
  const slots = hosts.flatMap((host) => Array.prototype.slice.call(slotsOf(host)));
  assert.ok(slots.length === 25, '占位不受加载上限影响');
  for (let i = 0; i < 24; i += 1) {
    view.click(loadBtnOf(slots[i]));
    slots[i].querySelector('img').fire('load', {});
  }
  assert.ok(view.zc.media.state().loaded === 24, '24 个已载');
  view.click(loadBtnOf(slots[24]));
  assert.ok(imgsOf(hosts[2]).length === 7, '第 25 个未装载');
  assert.ok(slots[24].textContent.indexOf('同时加载数已达上限') >= 0, '上限提示在场');
  assert.ok(view.zc.media.caps().maxLoaded === 24, '上限值快照');
});

/* ======================================================================
 * GIF 动画控制
 * ====================================================================== */
test('GIF 默认静态→点击装载即播放（显式意图），可暂停/恢复（恢复重写同一 URL）', async () => {
  const view = await boot();
  const host = renderHost(view, '![动图](' + OK_GIF + ')');
  const slot = slotsOf(host)[0];
  assert.ok(slot.textContent.indexOf('载入动图') >= 0, 'gif 占位文案区分');
  assert.ok(imgsOf(host).length === 0, '默认零装载');
  view.click(loadBtnOf(slot));
  const img = imgsOf(host)[0];
  assert.ok(img.getAttribute('src') === OK_GIF, '点击即播放（用户显式动作）');
  img.fire('load', {});
  assert.ok(slot.getAttribute('data-zc-media') === 'loaded', '播放中');
  const pauseBtn = slot.querySelector('.zc-media-gifbtn');
  assert.ok(pauseBtn && pauseBtn.textContent === '暂停动画', '暂停按钮在场');
  view.click(pauseBtn);
  assert.ok(img.getAttribute('src') === null, '暂停即撤 src（停帧）');
  assert.ok(slot.getAttribute('data-zc-media') === 'paused', '暂停态');
  assert.ok(slot.textContent.indexOf('已暂停') >= 0, '暂停说明在场');
  assert.ok(slot.querySelector('.zc-media-gifbtn').textContent === '播放动画', '恢复按钮在场');
  view.click(slot.querySelector('.zc-media-gifbtn'));
  const img2 = imgsOf(host)[0];
  assert.ok(img2 === img, '恢复复用同一 img');
  assert.ok(img2.getAttribute('src') === OK_GIF, '恢复重写同一已校验 URL');
});

test('减少动态效果不抑制 GIF：装载后照常自动播放（2026-12-18 裁定「所有动画忽略系统减少动态效果」）', async () => {
  const view = await boot();
  view.window.matchMedia = () => ({ matches: true });   /* 系统要求 reduce：媒体分片不再读它 */
  const host = renderHost(view, '![动图](' + OK_GIF + ')');
  const slot = slotsOf(host)[0];
  view.click(loadBtnOf(slot));
  const img = imgsOf(host)[0];
  assert.ok(img.getAttribute('src') === OK_GIF, 'reduce 下装载即写 src（自动播放，不暂停）');
  assert.ok(slot.getAttribute('data-zc-media') === 'loading', '装载中而非 paused');
  img.fire('load', {});
  assert.ok(slot.getAttribute('data-zc-media') === 'loaded', '播放中');
  const pauseBtn = slot.querySelector('.zc-media-gifbtn');
  assert.ok(pauseBtn && pauseBtn.textContent === '暂停动画', '播放/暂停控制照常');
  view.click(pauseBtn);
  assert.ok(img.getAttribute('src') === null, '显式暂停仍可用');
  assert.ok(slot.textContent.indexOf('已暂停') >= 0, '暂停说明在场');
  assert.ok(view.zc.media.state().timers === 0, '零残留定时器');
});

test('GIF 装载超时同样撤回', async () => {
  const view = await boot();
  const host = renderHost(view, '![动图](' + OK_GIF + ')');
  const slot = slotsOf(host)[0];
  view.click(loadBtnOf(slot));
  view.advance(15000);
  assert.ok(slot.getAttribute('data-zc-media') === 'idle', '超时撤回');
  assert.ok(slot.textContent.indexOf('加载超时') >= 0, '提示在场');
});

/* ======================================================================
 * 灯箱
 * ====================================================================== */
function openLoadedBox(view, url) {
  const host = renderHost(view, '![截图](' + url + ')');
  const slot = slotsOf(host)[0];
  view.click(loadBtnOf(slot));
  const img = imgsOf(host)[0];
  img.fire('load', {});
  view.click(img);
  return { host, slot, img };
}

test('灯箱打开：覆盖层在 body、role=dialog、aria-modal、caption 优先 alt、关闭钮「关闭 (Esc)」、焦点落在关闭钮', async () => {
  const view = await boot();
  const { host } = openLoadedBox(view, OK_URL);
  const box = view.q('.zc-media-box');
  assert.ok(box !== null, '覆盖层在场');
  assert.ok(box.getAttribute('role') === 'dialog', 'role=dialog');
  assert.ok(box.getAttribute('aria-modal') === 'true', 'aria-modal');
  const cap = box.querySelector('.zc-media-box-cap');
  assert.ok(cap !== null && cap.firstChild.textContent === '截图', 'caption 优先用 alt');
  const close = box.querySelector('.zc-media-box-close');
  assert.ok(close !== null && close.textContent === '关闭 (Esc)', '关闭钮带 Esc 提示');
  assert.ok(view.doc.activeElement === close, '焦点在关闭钮');
  assert.ok(view.zc.media.state().box === true, '状态快照');
  assert.ok(host.isConnected === true, '原位内容不动');
  view.zc.media.close();
  /* 无 alt：caption 回退为完整 src */
  const host2 = renderHost(view, '![](' + OK_URL + ')');
  view.click(loadBtnOf(slotsOf(host2)[0]));
  imgsOf(host2)[0].fire('load', {});
  view.click(imgsOf(host2)[0]);
  const box2 = view.q('.zc-media-box');
  const cap2 = box2.querySelector('.zc-media-box-cap');
  assert.ok(cap2 !== null && cap2.firstChild.textContent === OK_URL, '无 alt 时 caption 用完整 src');
  view.zc.media.close();
});

test('灯箱 Esc 关闭、背板点击关闭、图内点击不关；关闭后零残留且焦点恢复', async () => {
  const view = await boot();
  const host = renderHost(view, '![截图](' + OK_URL + ')');
  const slot = slotsOf(host)[0];
  const btn = loadBtnOf(slot);
  view.click(btn);
  const img = imgsOf(host)[0];
  img.fire('load', {});
  btn.focus();               /* 开箱前制造可恢复的前焦点（占位 span[tabindex] 可聚焦） */
  view.click(img);           /* 开箱 */
  assert.ok(view.q('.zc-media-box') !== null, '灯箱已开');
  view.q('.zc-media-box').querySelector('.zc-media-box-close').fire('keydown', { key: 'Escape' });
  assert.ok(view.q('.zc-media-box') === null, 'Esc 关闭');
  assert.ok(view.doc.activeElement === btn, '焦点恢复到打开前位置');
  assert.ok(view.zc.media.state().box === false, '快照归零');

  view.click(img);
  view.q('.zc-media-box').fire('click', {});   /* 无 target → 即背板 */
  assert.ok(view.q('.zc-media-box') === null, '背板点击关闭');

  view.click(img);
  view.q('.zc-media-box img').fire('click', {});
  assert.ok(view.q('.zc-media-box') !== null, '灯箱内图点击不关');
  view.zc.media.close();
  assert.ok(view.q('.zc-media-box') === null, 'close() 兜底关闭');

  /* 关闭后旧监听已摘：对原位 img 再派发 Esc 不抛、不再开箱 */
  img.fire('keydown', { key: 'Escape' });
  assert.ok(view.q('.zc-media-box') === null, '残留监听零响应');
});

test('灯箱焦点圈：开着时向箱外聚焦会被拉回灯箱（模态焦点陷阱）', async () => {
  const view = await boot();
  const { slot, img } = openLoadedBox(view, OK_URL);
  const box = view.q('.zc-media-box');
  const close = box.querySelector('.zc-media-box-close');
  loadBtnOf(slot).focus();   /* 灯箱开着时向箱外元素聚焦：focusout 被陷阱拉回 */
  assert.ok(view.doc.activeElement === close, '焦点被拉回灯箱关闭钮');
  assert.ok(view.zc.media.state().box === true, '灯箱未被外部操作关闭');
  view.zc.media.close();
});

test('灯箱焦点圈：Tab 在灯箱按钮间循环不出界；focusout 逃逸拉回', async () => {
  const view = await boot();
  const { img } = openLoadedBox(view, OK_GIF);   /* gif 灯箱含播放钮 + 关闭钮两个聚焦点 */
  const box = view.q('.zc-media-box');
  const close = box.querySelector('.zc-media-box-close');
  const play = box.querySelector('.zc-media-gifbtn');
  assert.ok(play !== null, 'gif 灯箱带播放钮');
  close.fire('keydown', { key: 'Tab' });
  assert.ok(view.doc.activeElement === play, 'Tab 从关闭钮进播放钮');
  play.fire('keydown', { key: 'Tab' });
  assert.ok(view.doc.activeElement === close, 'Tab 循环回关闭钮');
  play.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.ok(view.doc.activeElement === close || view.doc.activeElement === play, '反向循环不出界');
  play.fire('focusout', { relatedTarget: view.doc.body });
  assert.ok(view.doc.activeElement === close || view.doc.activeElement === play, '焦点逃逸被拉回灯箱');
  view.zc.media.close();
});

test('灯箱装载：默认直接装载（gif 即播放；reduce 也不抑制）；超时给撤回提示不关箱；失败给提示', async () => {
  const view = await boot();
  const { img } = openLoadedBox(view, OK_URL);
  const box = view.q('.zc-media-box');
  assert.ok(box.querySelector('img').getAttribute('src') === OK_URL, '灯箱打开即装载');
  img.fire('load', {});
  view.advance(15000);
  assert.ok(box.querySelector('.zc-media-note') !== null, '超时提示在场');
  assert.ok(box.querySelector('img').getAttribute('src') === null, '超时撤 src');
  assert.ok(view.q('.zc-media-box') !== null, '超时不自动关箱');
  view.zc.media.close();

  const host2 = renderHost(view, '![坏图](' + OK_URL + ')');
  view.click(loadBtnOf(slotsOf(host2)[0]));
  const img2 = imgsOf(host2)[0];
  img2.fire('load', {});
  view.click(img2);
  const box2 = view.q('.zc-media-box');
  box2.querySelector('img').fire('error', {});
  assert.ok(box2.textContent.indexOf('预览加载失败') >= 0, '失败提示在场');
  view.zc.media.close();
});

test('灯箱打开约束：loading 中不可开；装载完成的 gif 可开且 reduce 下灯箱照常自动装载', async () => {
  const view = await boot();
  const host = renderHost(view, '![慢图](' + OK_URL + ')');
  const slot = slotsOf(host)[0];
  view.click(loadBtnOf(slot));
  imgsOf(host)[0].fire('click', {});
  assert.ok(view.q('.zc-media-box') === null, '装载中不开灯箱');
  imgsOf(host)[0].fire('load', {});
  imgsOf(host)[0].fire('click', {});
  assert.ok(view.q('.zc-media-box') !== null, '装载完成可开');
  view.zc.media.close();

  view.window.matchMedia = () => ({ matches: true });   /* reduce：灯箱不再按它抑制装载 */
  const host2 = renderHost(view, '![动图](' + OK_GIF + ')');
  const slot2 = slotsOf(host2)[0];
  view.click(loadBtnOf(slot2));
  const img2 = imgsOf(host2)[0];
  assert.ok(img2.getAttribute('src') === OK_GIF, 'reduce 下原位照常自动播放');
  img2.fire('load', {});
  view.click(img2);
  const box2 = view.q('.zc-media-box');
  assert.ok(box2 !== null, '已装载 gif 可开灯箱');
  assert.ok(box2.querySelector('img').getAttribute('src') === OK_GIF, 'reduce 下灯箱打开即装载');
  view.zc.media.close();
});

/* ======================================================================
 * 生命周期：unmount 零残留、切帖不占上限、重挂载可用
 * ====================================================================== */
test('unmount 零残留：灯箱节点、slot 记录、定时器、img src 全归零', async () => {
  const view = await boot();
  const { host, img } = openLoadedBox(view, OK_URL);
  const host2 = renderHost(view, '![另一张](' + HTTPS + CAMO + '/z.gif)');
  view.click(loadBtnOf(slotsOf(host2)[0]));
  assert.ok(view.zc.media.state().slots >= 2, '前置：多条记录');
  assert.ok(view.zc.media.state().box === true, '前置：灯箱开着');
  const mediaEntry = view.zc.modules.find((m) => m.name === 'media');
  mediaEntry.module.unmount();
  const state = view.zc.media.state();
  assert.ok(state.slots === 0, '记录清零');
  assert.ok(state.loaded === 0, '已载清零');
  assert.ok(state.box === false, '灯箱关闭');
  assert.ok(state.timers === 0, '定时器清零');
  assert.ok(view.q('.zc-media-box') === null, '灯箱节点移除');
  assert.ok(img.getAttribute('src') === null, '已载 img 撤 src');
  assert.ok(imgsOf(host2)[0] === null || imgsOf(host2)[0].getAttribute('src') === null, '在途 img 撤 src');
  mediaEntry.module.mount();
  const host3 = renderHost(view, '![重挂后](' + OK_URL + ')');
  view.click(loadBtnOf(slotsOf(host3)[0]));
  imgsOf(host3)[0].fire('load', {});
  assert.ok(slotsOf(host3)[0].getAttribute('data-zc-media') === 'loaded', '重挂载后装载可用');
});

test('全视图逆序卸载后假时钟零挂起（与 T030/T057 口径一致）', async () => {
  const view = await boot();
  openLoadedBox(view, OK_URL);
  renderHost(view, '![第二张](' + HTTPS + CAMO + '/q.png)');
  const mods = view.zc.modules;
  for (let i = mods.length - 1; i >= 0; i -= 1) {
    const m = mods[i] && mods[i].module;
    if (m && typeof m.unmount === 'function') m.unmount();
  }
  assert.ok(view.clock.pending() === 0, '假时钟零挂起');
  assert.ok(view.q('.zc-media-box') === null, '零灯箱残留');
});

test('切帖重渲后：旧记录不占同时加载数上限，新帖可装载', async () => {
  const view = await boot();
  const host1 = renderHost(view, '![第一帖](' + OK_URL + ')');
  view.click(loadBtnOf(slotsOf(host1)[0]));
  imgsOf(host1)[0].fire('load', {});
  assert.ok(view.zc.media.state().loaded === 1, '前置：一帖一图已载');
  view.doc.body.removeChild(host1);   /* 模拟切帖重渲后的脱离（59-detail 是 zcClear 容器） */
  assert.ok(view.zc.media.state().loaded === 0, '脱离文档的记录不占上限');
  const host2 = renderHost(view, '![第二帖](' + HTTPS + CAMO + '/b.png)');
  view.click(loadBtnOf(slotsOf(host2)[0]));
  imgsOf(host2)[0].fire('load', {});
  assert.ok(slotsOf(host2)[0].getAttribute('data-zc-media') === 'loaded', '新帖装载成功');
});

test('详情视图集成：正文与评论里的图片都出占位，点击装载全程零 callTool', async () => {
  const view = await boot({
    community_detail: { ok: true, topic: topic(), links: LINKS },
    community_comments: {
      ok: true, issue: 7, page: 1, perPage: 25, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false,
      items: [{ id: 901, type: 'issue', author: 'bob', authorAvatar: null, body: '评论带图 ![评图](' + OK_URL + '?v=2)', bodyTruncated: false, createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z', htmlUrl: null, review: null }],
    },
  });
  await flush();
  view.zc.select(7);
  await flush();
  const detail = view.el('zc-detail');
  assert.ok(detail !== null, '详情在场');
  const slots = detail.querySelectorAll('.zc-media');
  assert.ok(slots.length === 3, '正文两图＋评论一图');
  assert.ok(detail.querySelectorAll('img').length === 0, '渲染期零 img');
  const before = view.calls.length;
  view.click(loadBtnOf(slots[0]));
  slots[0].querySelector('img').fire('load', {});
  assert.ok(slots[0].getAttribute('data-zc-media') === 'loaded', '正文图装载成功');
  assert.ok(view.calls.length === before, '装载零 callTool');
  view.click(slots[0].querySelector('img'));
  assert.ok(view.q('.zc-media-box') !== null, '详情内可开灯箱');
});

/* ======================================================================
 * 静态守卫与词条
 * ====================================================================== */
function stripBlocks(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}
test('静态守卫：62/11 分片顶层只声明＋ZC.register，分片序正确', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('11-css-media.js') > parts.indexOf('10-css-shell.js'), '媒体样式在 shell 样式之后');
  assert.ok(parts.indexOf('11-css-media.js') < parts.indexOf('12-css-chrome.js'), '媒体样式在 chrome 样式之前');
  assert.ok(parts.indexOf('62-media.js') > parts.indexOf('60-composer.js'), 'media 分片在 composer 之后');
  assert.ok(parts.indexOf('62-media.js') < parts.indexOf('90-boot.js'), 'media 分片在 boot 之前');
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  [MEDIA_SRC, MEDIA_CSS_SRC].forEach((src) => {
    const offenders = [];
    stripBlocks(src).split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], '分片顶层只允许声明与 ZC.register');
  });
  const stripped = stripBlocks(MEDIA_SRC);
  /* 两个 src 写入点、各守其界：正文图片的固定白名单工厂（zcMediaArmSrc，校验后闭包持有）＋
     受信头像主机直载（zcMediaAvatar，豁免面只限头像两主机形态，见头像用例） */
  assert.equal((stripped.match(/setAttribute\("src"/g) || []).length, 2, 'src 写入点恰两处（正文图片工厂＋头像直载）');
});

test('静态守卫：62 分片禁用接口、零导航外跳、零协议与主机字面量、零 <img 字面量', () => {
  const stripped = stripBlocks(MEDIA_SRC);
  const forbidden = [
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\binnerHTML\b/, 'innerHTML'], [/\bouterHTML\b/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write\s*\(/, 'document.write'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'], [/sendBeacon/, 'sendBeacon'],
    [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'], [/\bsetInterval\b/, 'setInterval'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, '伪协议字面量'],
    [/\bwindow\.open\b/, 'window.open'], [/location\s*\.\s*(href|assign|replace|src)/, '页面导航'],
    [/createObjectURL/, 'objectURL 句柄'], [/MutationObserver/, 'MutationObserver'],
  ];
  const hits = forbidden.filter(([re]) => re.test(stripped)).map(([, name]) => name);
  assert.deepEqual(hits, [], '出现禁用接口: ' + hits.join('、'));
  assert.ok(!/github\.com/i.test(MEDIA_SRC), '零完整主站字面量');
  /* 图片主机域名一律运行期分段拼装（同仓库既有口径）：整段主机名不得连续出现
     （user-images 是 private-user-images 的子串，豁免由后一条 private 前缀判据覆盖） */
  [CAMO, AVATARS, USER_IMAGES, PRIVATE_IMAGES, OPENGRAPH].forEach((hostName) => {
    if (hostName === USER_IMAGES) return;
    assert.ok(!MEDIA_SRC.includes(hostName), '零连续图片主机字面量: ' + hostName);
  });
  assert.ok(!/https?:\/\//.test(MEDIA_SRC), '零连续协议串字面量');
  assert.ok(!MEDIA_SRC.includes('<img'), '零 <img 字面量（静态产物守卫同口径）');
  assert.ok(!MEDIA_CSS_SRC.includes('<img') && !MEDIA_CSS_SRC.includes('svg'), '样式分片零资源字面量');
});

test('CSS 卫生：颜色只经 --zc-*，零 hex/rgb、零字族、零 z-index、零动画', () => {
  const css = stripBlocks(MEDIA_CSS_SRC).replace(/\\n/g, '\n');
  const body = css.split('\n').map((line) => line.replace(/^ {4}/, '')).join('\n')
    .replace(/var\(ZC_MEDIA_CSS = /, '')
    .replace(/\]\.join\("\\n"\);?/, '');
  const rules = body.replace(/',\s*'/g, '\n');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(rules), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(rules), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-family/i.test(rules), '不硬编码字族');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(rules), '字号不用绝对长度');
  assert.ok(!/z-index/i.test(rules), '不引入 z-index');
  assert.ok(!/@keyframes/i.test(rules) && !/animation/i.test(rules) && !/transition/i.test(rules), '零动画零过渡（减少动态效果天然满足）');
  assert.ok(rules.indexOf('--zc-') >= 0, '颜色只经 --zc-* 令牌');
});

test('词条：media.* 中英键集一致、占位符一致、代码引用的键都存在', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const table = view.zc.strings();
  const zh = Object.keys(table.zh).filter((k) => k.indexOf('media.') === 0).sort();
  const en = Object.keys(table.en).filter((k) => k.indexOf('media.') === 0).sort();
  assert.ok(zh.length >= 16, '词条已合并: ' + zh.length);
  assert.deepEqual(zh, en, '中英键集一致');
  const placeholders = (s) => (String(s).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zh.forEach((key) => assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key));
  const used = [];
  const re = /zcMediaT\("([a-zA-Z0-9]+)"/g;
  let m;
  while ((m = re.exec(MEDIA_SRC))) used.push(m[1]);
  assert.ok(used.length >= 15, '收集到词条引用: ' + used.length);
  used.forEach((key) => {
    assert.ok(table.zh['media.' + key] !== undefined, 'zh 缺 media.' + key);
    assert.ok(table.en['media.' + key] !== undefined, 'en 缺 media.' + key);
  });
});

test('接口面：ZC.media 快照与纯函数齐全，重复 init 不抛', () => {
  const view = H.loadView({ tools: TOOLS_OK });
  const media = view.zc.media;
  assert.deepEqual(Object.keys(media).sort(), ['avatar', 'avatarOk', 'caps', 'close', 'hostOf', 'isGif', 'policy', 'slot', 'state']);
  assert.equal(typeof media.policy(OK_URL), 'string');
  assert.ok(media.hostOf(HTTPS + CAMO + '/x.png') === CAMO, 'hostOf 提取域名');
  assert.ok(media.hostOf('not a url') === 'not a url', 'hostOf 对非 url 退化为原串小写');
  assert.ok(media.reduced === undefined, 'reduce 接口已随裁定移除（不再读系统减少动态效果）');
  const entry = view.zc.modules.find((m) => m.name === 'media');
  assert.doesNotThrow(() => entry.module.init({ zc: view.zc }), '重复 init 不抛');
});

/* ======================================================================
 * 头像（SPEC2 §4.6）：受信头像主机直载豁免，其余主机照旧零直载
 * ====================================================================== */
const AVATAR_OK = HTTPS + AVATARS + '/u/9919?v=4';
const AVATAR_GH = HTTPS + GH + '/ByteRax.png?size=48';

test('头像豁免：两受信主机形态直载（lazy/no-referrer/async）＋首字母色盘兜底；onerror 摘 img', async () => {
  const view = await H.loadView({ tools: TOOLS_OK });
  assert.equal(view.zc.media.avatarOk(AVATAR_OK, 'octocat'), true, 'avatars 主机任意路径放行');
  assert.equal(view.zc.media.avatarOk(AVATAR_GH, 'ByteRax'), true, '主站 /<login>.png（带查询串）放行');
  assert.equal(view.zc.media.avatarOk(HTTPS + GH + '/ByteRax.png?size=48', 'byterax'), true, 'login 大小写不敏感');
  /* 拒绝面：其它主机、主站非 <login>.png 路径、SVG 形态、反斜杠与控制字符、非 https */
  assert.equal(view.zc.media.avatarOk(HTTPS + 'evil.example/a.png', 'a'), false, '白名单外主机拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + GH + '/user-attachments/assets/x.png', 'a'), false, '主站非头像路径拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + AVATARS + '/u/1.svg', 'a'), false, 'SVG 形态拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + GH + '/Byte Rex.png', 'Byte Rex'), false, 'login 非法字符拒绝');
  assert.equal(view.zc.media.avatarOk('http://' + AVATARS + '/u/1', 'a'), false, '非 https 拒绝');
  assert.equal(view.zc.media.avatarOk(null, 'a'), false, '非串拒绝');
  /* 伪装子域／拼后缀／裸父域：头像豁免面主机严格全等（比正文图片白名单更窄，不做后缀匹配） */
  assert.equal(view.zc.media.avatarOk(HTTPS + 'evil.' + AVATARS + '/u/1', 'a'), false, 'avatars 前拼子域拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + AVATARS + '.evil.com/u/1', 'a'), false, 'avatars 后拼后缀拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + 'githubusercontent' + '.com/u/1', 'a'), false, '裸父域拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + GH + '.evil.com/ByteRax.png', 'ByteRax'), false, '主站拼后缀拒绝');
  assert.equal(view.zc.media.avatarOk(HTTPS + 'evil.' + GH + '/ByteRax.png', 'ByteRax'), false, '主站伪装子域拒绝');
  const box4 = view.zc.media.avatar(HTTPS + 'evil.' + AVATARS + '/u/1', 'eve', '');
  assert.ok(box4.querySelector('img') === null, '伪装子域零直载（只色盘）');
  const box = view.zc.media.avatar(AVATAR_OK, 'octocat', '');
  assert.ok(box.classList.contains('zc-avatar'), '头像容器');
  const img = box.querySelector('img');
  assert.ok(img !== null, '直载 img 在场');
  assert.equal(img.getAttribute('src'), AVATAR_OK, '渲染期即写 src（豁免显式加载）');
  assert.equal(img.getAttribute('loading'), 'lazy', '懒加载');
  assert.equal(img.getAttribute('referrerpolicy'), 'no-referrer', 'no-referrer');
  assert.equal(img.getAttribute('decoding'), 'async', '异步解码');
  assert.ok(box.querySelector('.zc-avatar-fallback') !== null, '首字母色盘兜底在场');
  img.fire('error', {});
  assert.ok(box.querySelector('img') === null, 'onerror 摘 img 露色盘');
  /* 主站 .png 形态同样直载 */
  const box2 = view.zc.media.avatar(AVATAR_GH, 'ByteRax', 'md');
  assert.ok(box2.querySelector('img') !== null && box2.classList.contains('is-md'), '主站头像直载＋md 尺寸类');
  /* 白名单外主机：不建 img（只色盘），零 src 写入 */
  const box3 = view.zc.media.avatar(HTTPS + 'evil.example/a.png', 'eve', '');
  assert.ok(box3.querySelector('img') === null, '白名单外零直载');
  assert.ok(box3.querySelector('.zc-avatar-fallback') !== null, '色盘兜底仍在');
});
