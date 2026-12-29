'use strict';
/* tests/community-view-templates.test.cjs —— 新话题抽屉的「话题类型」分类与环境信息（60-composer.js）
 * 的离线回归。夹具同 community-view-composer（tests/helpers/community-view-harness.cjs）。
 * C31 新口径（2026-12-29）：分类＝三分类 feedback／feature／bug（标签与说明照参考逐字），切分类
 * 只记状态（issueForm.category 同款）——模板自动改写草稿的旧体系已整体撤销：templates.apply 与
 * composer.tpl.* 词条删除，kinds 面与 env* 纯函数保留；抽屉打开／关闭不复位分类，发布成功才复位
 * feedback；发布载荷带 category（服务端加标题前缀），快捷行发 discussion（在 composer 测试钉）。
 * 环境信息沿用 2026-12-28 口径：「附加环境信息」缺省勾选、勾选框只是开关（编辑器正文从不被改写）、
 * 发布时才把环境行追加到载荷正文末尾；构造含假路径／假日志／假聊天的输入断言环境信息与载荷都
 * 不出现它们（无自动采集，零新增工具调用）；未勾选时载荷恰为编辑器文本。 */

const assert = require('node:assert/strict');
const H = require('./helpers/community-view-harness.cjs');
const { test, flush, callsOf } = H;

const EMPTY_LIST = { ok: true, items: [] };
const VERSION = '1.5.43';
const TOOLS_OK = { community_list: EMPTY_LIST, community_ready: { ok: true, version: VERSION } };
const TOPIC_OK = { community_topic: { ok: true, number: 5, html_url: null } };
const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS_OK, tools || {}, TOPIC_OK), opts);
/* hostNav() 把夹具 navigator 补成真宿主的样子：UA 带 ZCode/x.y.z、平台 MacIntel、userAgentData 可异步给系统版本 */
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ZCode/4.2.1 Chrome/152.0.7977.130';
const hostNav = (view, osVersion) => {
  view.navigator.userAgent = UA;
  view.navigator.platform = 'MacIntel';
  if (osVersion !== undefined) {
    view.probes = 0;
    view.navigator.userAgentData = {
      platform: 'macOS',
      getHighEntropyValues(keys) { view.probes += 1; return Promise.resolve({ platform: 'macOS', platformVersion: osVersion }); },
    };
  }
  return view;
};
const parts = (os) => ({ plugin: VERSION, zcode: '4.2.1', os });
const label = (os) => os + ' · ZCode 4.2.1 · Plugin ' + VERSION;
const sig = (p) => '<!-- Environment: ZCode Token Usage Statusbar v' + p.plugin + ' | ZCode v' + p.zcode + ' | ' + p.os + ' -->\n\n'
  + '_Environment: Plugin v' + p.plugin + ' · ZCode v' + p.zcode + ' · ' + p.os + '_';

const fill = (view, sel, text) => {
  const node = view.q(sel);
  node.value = text;
  node.fire('input', {});
  return node;
};
const openTopic = (view) => view.zc.composer.openNewTopic();
const pickCat = (view, kind) => {
  const cat = view.el('zc-comp-category');
  cat.value = kind;
  cat.fire('change', {});
};
const checkEnv = (view, on) => {
  const box = view.el('zc-comp-env');
  box.checked = on === true;
  box.fire('change', {});
};
const table = (view) => view.zc.strings();

/* ======================================================================
 * ① 分类下拉构建与词条（C31）
 * ====================================================================== */
test('分类下拉构建：三分类按序（标签与说明照参考逐字）；缺省 feedback；apply 已删、tpl 词条清零；未进抽屉不出现', async () => {
  const view = hostNav(await boot());
  assert.ok(view.el('zc-comp-category') === null, '未进抽屉无分类下拉');
  assert.ok(view.el('zc-comp-env') === null, '未进抽屉无环境开关');
  openTopic(view);
  const cat = view.el('zc-comp-category');
  assert.ok(cat !== null, '抽屉有分类下拉');
  assert.equal(cat.getAttribute('aria-label'), '选择话题类型');
  assert.deepEqual(cat.children.map((o) => o.textContent), ['讨论与交流', '功能建议 Feature', '问题反馈 Bug'], '三分类按序（C31，标签照参考）');
  assert.deepEqual(cat.children.map((o) => o.getAttribute('title')), ['经验分享、问题求助与综合交流', '提出新能力构想或交互改进建议', '反馈卡顿、异常、样式错位或回归问题'], '分类说明照参考逐字（option title）');
  assert.deepEqual(cat.children.map((o) => o.getAttribute('value')), ['feedback', 'feature', 'bug'], 'value 是服务端枚举名');
  assert.equal(cat.value, 'feedback', '缺省 feedback');
  assert.equal(view.el('zc-comp-env').checked, true, '环境信息开关缺省勾选');
  assert.ok(view.text().includes('附加环境信息'), '开关标签');
  assert.equal(view.el('zc-comp-env-row').getAttribute('title'), '发布时在正文末尾追加系统及系统版本、ZCode 版本、插件版本；编辑器里的正文不会被改写', '提示明示内容与「不改写正文」');
  assert.equal(view.q('.zc-comp-env-preview').textContent, label('macOS'), '预览小字＝系统 · ZCode 版本 · Plugin 版本（探不到系统版本只给族名）');

  const zh = table(view).zh;
  const en = table(view).en;
  const pick = (t) => Object.keys(t).filter((k) => /^composer\.(env|cat)\./.test(k)).sort();
  assert.ok(pick(zh).length >= 8, '分类与环境词条数量合理');
  assert.deepEqual(pick(zh), pick(en), '中英键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  pick(zh).forEach((key) => {
    assert.equal(placeholders(zh[key]), placeholders(en[key]), key + ' 占位符中英一致');
    assert.ok(String(zh[key]).length > 0, 'zh 非空 ' + key);
  });
  /* 模板旧体系清零：apply 导出与 composer.tpl.* 词条都不复存在（C31 撤销） */
  assert.equal(typeof view.zc.composer.templates.apply, 'undefined', 'templates.apply 已删');
  ['bug', 'feature', 'help', 'discussion'].forEach((kind) => {
    ['title', 'body'].forEach((part) => {
      const key = 'composer.tpl.' + kind + '.' + part;
      assert.ok(typeof zh[key] === 'undefined' && typeof en[key] === 'undefined', 'tpl 词条已清：' + key);
    });
  });
  assert.deepEqual(H.plain(view.zc.composer.templates.kinds), ['feedback', 'feature', 'bug'], 'kinds 面钉住三分类');
  view.click('#zc-comp-close');   /* 返回讨论串关抽屉 */
  assert.ok(view.el('zc-comp-category') === null, '关闭后分类下拉退场');
});

/* ======================================================================
 * ② 切分类只记状态（zh／en）
 * ====================================================================== */
test('切分类只记状态：已手输标题正文一字不变；抽屉开关不复位、保留上次选择（zh／en）', async () => {
  const view = hostNav(await boot());
  openTopic(view);
  fill(view, '#zc-comp-title', '我的标题');
  fill(view, '#zc-comp-body', '我已经写的内容');
  for (const kind of ['bug', 'feature', 'bug', 'feedback']) {
    pickCat(view, kind);
    assert.equal(view.el('zc-comp-category').value, kind, '选择记入状态：' + kind);
    assert.equal(view.el('zc-comp-title').value, '我的标题', kind + '：标题一字不动');
    assert.equal(view.el('zc-comp-body').value, '我已经写的内容', kind + '：正文一字不动（模板自动改写已撤销）');
    assert.equal(view.zc.composer.getDraft().body, '我已经写的内容', kind + '：草稿同步且未被改写');
  }
  pickCat(view, 'feature');
  view.click('#zc-comp-close');
  openTopic(view);
  assert.equal(view.el('zc-comp-category').value, 'feature', '关抽屉重开保留上次选择（不复位）');
  assert.equal(view.el('zc-comp-body').value, '我已经写的内容', '重开后正文仍是自己的');

  const en = hostNav(await boot({}, { locale: 'en-US' }));
  openTopic(en);
  const cat = en.el('zc-comp-category');
  assert.deepEqual(cat.children.map((o) => o.textContent), ['Discussion & Feedback', 'Feature Request', 'Bug Report'], 'en 标签照参考');
  pickCat(en, 'bug');
  assert.equal(cat.value, 'bug', 'en 选择同样只记状态');
  fill(en, '#zc-comp-title', 'My title');
  assert.equal(en.el('zc-comp-body').value, '', 'en：正文不被任何分类改写');
});

/* ======================================================================
 * ③ 发布载荷随分类（category 透传，服务端加前缀）；成功后复位 feedback
 * ====================================================================== */
test('发布载荷带 category：缺省 feedback、选 bug 随载荷；成功后分类复位 feedback（下次打开即缺省）', async () => {
  const view = hostNav(await boot());
  openTopic(view);
  pickCat(view, 'bug');
  fill(view, '#zc-comp-title', '分类随载荷的标题');
  fill(view, '#zc-comp-body', '正文照旧原样');
  view.click('#zc-comp-publish');
  await flush();
  const calls = callsOf(view, 'community_topic');
  assert.equal(calls.length, 1, '一次发布一次调用（无确认框）');
  assert.deepEqual(calls[0].input, {
    title: '分类随载荷的标题',
    body: '正文照旧原样\n\n---\n' + sig(parts('macOS')),
    category: 'bug',
    confirmed: true,
  }, '载荷＝编辑器正文（去首尾空白）＋分隔线＋环境行＋category（前缀由服务端加）');
  assert.ok(view.zc.state.currentIssue === 5, '成功选中新帖');
  openTopic(view);
  assert.equal(view.el('zc-comp-category').value, 'feedback', '成功后复位 feedback（参考 issueForm.category 同款）');
  assert.ok(view.el('zc-comp-title').value === '' && view.el('zc-comp-body').value === '', '成功草稿清空');
});

/* ======================================================================
 * ④ 环境信息：缺省勾选、发布时追加、勾选不改写正文、未勾选不带；正文可留空（C28 同口径）
 * ====================================================================== */
test('缺省（勾选）发布：正文可留空＝载荷正文只有环境行（仅凭标题创建）；编辑器文本保持空', async () => {
  const view = hostNav(await boot());
  openTopic(view);
  fill(view, '#zc-comp-title', '只有标题的话题');
  assert.equal(view.el('zc-comp-body').value, '', '编辑器文本为空（环境信息不进编辑器）');
  view.click('#zc-comp-publish');
  await flush();
  const calls = callsOf(view, 'community_topic');
  assert.equal(calls.length, 1, '一次发布一次调用（无确认框）');
  assert.deepEqual(calls[0].input, { title: '只有标题的话题', body: sig(parts('macOS')), category: 'feedback', confirmed: true },
    '空正文＝只有环境行（参考 appendEnvSignatureIfMissing 式样）');
  assert.equal(view.el('zc-dialog').hidden, true, '无确认浮层');
});

test('系统版本异步探明后就地刷新预览并进载荷：探一次、关开抽屉不再探、失败也只探一次', async () => {
  const view = hostNav(await boot(), '27.0.1');
  openTopic(view);
  assert.equal(view.q('.zc-comp-env-preview').textContent, label('macOS'), '探明前只给族名');
  await flush();
  assert.equal(view.probes, 1, '抽屉打开时探恰一次');
  assert.equal(view.q('.zc-comp-env-preview').textContent, label('macOS 27.0.1'), '探明后就地刷新预览小字');
  assert.equal(view.el('zc-comp-body').value, '', '探测不动正文');
  view.click('#zc-comp-close');
  openTopic(view);
  await flush();
  assert.equal(view.probes, 1, '同一页面只探一次');
  assert.equal(view.q('.zc-comp-env-preview').textContent, label('macOS 27.0.1'), '重开抽屉沿用探明结果');
  fill(view, '#zc-comp-title', '带系统版本的标题');
  fill(view, '#zc-comp-body', '正文内容');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(callsOf(view, 'community_topic')[0].input.body, '正文内容\n\n---\n' + sig(parts('macOS 27.0.1')), '载荷带系统版本');

  const failing = hostNav(await boot(), 'reject');
  failing.navigator.userAgentData.getHighEntropyValues = () => { failing.probes += 1; return Promise.reject(new Error('denied')); };
  openTopic(failing);
  await flush();
  assert.equal(failing.probes, 1, '失败也只探一次');
  assert.equal(failing.q('.zc-comp-env-preview').textContent, label('macOS'), '探不到只给族名');
  failing.click('#zc-comp-close');
  openTopic(failing);
  await flush();
  assert.equal(failing.probes, 1, '失败后重开抽屉不再探（无重试风暴）');

  const throwing = hostNav(await boot(), '27.0.1');
  throwing.navigator.userAgentData.getHighEntropyValues = () => { throwing.probes += 1; throw new Error('blocked'); };
  openTopic(throwing);
  await flush();
  throwing.click('#zc-comp-close');
  openTopic(throwing);
  await flush();
  assert.equal(throwing.probes, 1, '探测同步抛错：吞掉且同样只试一次');
  assert.equal(throwing.q('.zc-comp-env-preview').textContent, label('macOS'), '抛错时只给族名');

  const dirty = hostNav(await boot(), '/Users/eve/secret 27.0.1');
  openTopic(dirty);
  await flush();
  assert.equal(dirty.q('.zc-comp-env-preview').textContent, label('macOS'), '版本串含路径形态：整体弃用，只给族名');

  const odd = hostNav(await boot(), { bad: 1 });
  openTopic(odd);
  await flush();
  assert.equal(odd.q('.zc-comp-env-preview').textContent, label('macOS'), '探到的版本不是字符串：按探不到处理，只给族名');
});

test('取消勾选后发布：载荷恰为编辑器文本、无环境信息（正文不裁剪）', async () => {
  const view = hostNav(await boot());
  openTopic(view);
  checkEnv(view, false);
  fill(view, '#zc-comp-title', '未勾选环境的标题');
  fill(view, '#zc-comp-body', '原样正文');
  view.click('#zc-comp-publish');
  await flush();
  const calls = callsOf(view, 'community_topic');
  assert.deepEqual(calls[0].input, { title: '未勾选环境的标题', body: '原样正文', category: 'feedback', confirmed: true }, '未勾选：正文原样');
  assert.ok(calls[0].input.body.indexOf('Environment') < 0, '无环境信息');
});

test('勾选切换不动文本：正文与草稿一字不变；全程零新增工具调用', async () => {
  const view = hostNav(await boot());
  openTopic(view);
  fill(view, '#zc-comp-title', '开关切换的标题');
  fill(view, '#zc-comp-body', '我已经写的内容');
  const before = view.el('zc-comp-body').value;
  checkEnv(view, false);
  assert.equal(view.el('zc-comp-body').value, before, '取消勾选不动文本');
  checkEnv(view, true);
  assert.equal(view.el('zc-comp-body').value, before, '再勾选也不动文本（环境信息不进编辑器）');
  assert.equal(view.zc.composer.getDraft().body, before, '草稿不动');
  view.click('#zc-comp-publish');
  await flush();
  const known = ['community_list', 'community_ready', 'community_status', 'community_preferences', 'community_draft_get', 'community_draft_set', 'community_draft_drop', 'community_topic', 'community_quick_issue',
    'community_detail', 'community_comments', 'community_reaction_list', 'community_activity'];   /* 成功选中新帖（ZC.select）连带详情车道取数；弹幕开页恰一次评论读取 */
  const extra = view.calls.filter((c) => known.indexOf(c.name) < 0);
  /* community_counts（W2）：会话内首个列表成功回包后的分段计数恰一次（会话级引导读） */
  assert.deepEqual(extra.filter((c) => c.name !== 'community_counts' && c.name !== 'community_activity'), [], '分类与环境信息全程零新增工具调用（除首屏与草稿/发布自身，含 identity 的连接态快照、W2 的计数恰一次与弹幕开页恰一次评论读取）');
});

test('环境信息纯函数只产白名单：输入含假路径／假日志／假聊天／假 token 也绝不外泄；系统与版本按规则收敛', () => {
  return boot().then((view) => {
    const t = view.zc.composer.templates;
    const dirtyUad = 'macOS; C:\\fake\\path\\notes.md /var/log/messages token=abc';
    const dirtyPlatform = 'Win32; //Users/eve/logs/main.log 聊天记录：秘密 ghp_ABCDEFGHIJKLMNOP';
    assert.equal(t.envPlatform(dirtyUad, ''), 'macOS', 'userAgentData.platform 优先：只取族名');
    assert.equal(t.envPlatform('', dirtyPlatform), 'Windows', '其次 platform：只取族名');
    assert.equal(t.envPlatform('', 'Linux x86_64'), 'Linux');
    assert.equal(t.envPlatform('', 'Weird /Users/eve/x'), 'Desktop', '认不出 → Desktop');
    assert.equal(t.envPlatform('', ''), 'Desktop');
    assert.equal(t.envOsFrom('macOS', '27.0.1'), 'macOS 27.0.1', 'macOS：platformVersion 即版本');
    assert.equal(t.envOsFrom('macOS', ''), 'macOS', '探不到版本只给族名');
    assert.equal(t.envOsFrom('Windows', '13.0.0'), 'Windows 11', 'Windows：platformVersion 主版本 13＝Windows 11');
    assert.equal(t.envOsFrom('Windows', '10.0.0'), 'Windows 10', '主版本 ≤10＝Windows 10');
    assert.equal(t.envOsFrom('Windows', ''), 'Windows', '探不到只给 Windows');
    assert.equal(t.envOsFrom('Windows', '13.0.0-evil'), 'Windows 11', 'Windows 不回显其数字');
    assert.equal(t.envOsFrom('Linux', '6.8.0-41-generic'), 'Linux 6.8.0', 'Linux：内核版本、去掉打包后缀');
    assert.equal(t.envOsFrom('Desktop', '1.0'), 'Desktop', '认不出的系统不带版本');
    assert.equal(t.envOsFrom('macOS', '/Users/eve/secret.log'), 'macOS', '版本串含路径形态：整体弃用');
    assert.equal(t.envZcodeVersion(UA), '4.2.1', '从 UA 的 ZCode/x.y.z 取');
    assert.equal(t.envZcodeVersion('Mozilla/5.0 (Macintosh) Chrome/120.0 Safari/537.36'), 'unknown', '没有 ZCode 段 → unknown');
    assert.equal(t.envZcodeVersion('ZCode/4.2.1-beta.1 Chrome/152'), '4.2.1-beta.1', '预发布标签保留');
    assert.equal(t.envZcodeVersion('ZCode/4.2.1/../../etc/passwd'), '4.2.1', '版本段遇非 [0-9A-Za-z._-] 即止，不吞路径');
    assert.equal(t.envZcodeVersion('ZCode/ghp_ABCDEFGHIJKLMNOP'), 'unknown', '非数字开头 → unknown');
    assert.equal(t.envZcodeVersion('ZCode/beta Chrome/152'), 'unknown', '非数字开头的普通词同样 unknown');
    assert.equal(t.envZcodeVersion('ZCode/4.2.1 ghp_ABCDEFGHIJKLMNOP'), '4.2.1', '版本段止于空白，后面的内容不进结果');
    assert.equal(t.envLabelFrom(parts('macOS 27.0.1')), 'macOS 27.0.1 · ZCode 4.2.1 · Plugin 1.5.43');
    const s = t.envSignatureFrom(parts('macOS 27.0.1'));
    assert.equal(s, sig(parts('macOS 27.0.1')), 'HTML 注释头＋一行斜体摘要（参考 buildSanitizedEnvSignature 式样）');
    ['logs/main.log', '聊天记录', '秘密', 'token=', 'notes.md', 'messages', '/Users/eve', 'fake', 'ghp_'].forEach((needle) => {
      assert.ok((s + t.envLabelFrom(parts(t.envOsFrom(t.envPlatform(dirtyUad, dirtyPlatform), dirtyPlatform))) + t.envZcodeVersion(dirtyUad)).indexOf(needle) < 0, '输出不含输入原文片段：' + needle);
    });
    assert.equal(t.envAppend('', parts('macOS 27.0.1')), s, '空正文＝只有环境信息');
    assert.equal(t.envAppend('  正文  ', parts('macOS 27.0.1')), '正文\n\n---\n' + s, '正文去首尾空白后：正文、空行、分隔线、环境信息');
    assert.equal(t.envAppend('正文\n\n---\n' + s, parts('macOS 27.0.1')), '正文\n\n---\n' + s, '已有环境信息不重复');
    assert.equal(t.envAppend('旧帖提到 ZCode v4.2.1 | macOS 27.0.1', parts('macOS 27.0.1')), '旧帖提到 ZCode v4.2.1 | macOS 27.0.1', '紧凑标签在场也不重复');
  });
});

test('插件版本来自就绪回执并按参考 sanitizeVersion 收敛：去前导 v、剔非法字符、非数字开头或密钥形态 → unknown；宿主没给 → unknown', async () => {
  const cases = [
    ['v1.5.43 (dirty)', '1.5.43dirty'],
    ['beta', 'unknown'],
    ['ghp_ABCDEFGHIJKLMNOP', 'unknown'],
    ['1.5.43 ghp_ABCDEFGHIJKLMNOP', 'unknown', '数字开头但含密钥形态：整体按不可信记 unknown（参考 SENSITIVE_LEAK_RE）'],
    ['/Users/eve/build 1.5.43', 'unknown', '含本地路径：同样整体拒绝'],
    [undefined, 'unknown'],
  ];
  for (const [given, expected, why] of cases) {
    const tools = Object.assign({}, TOOLS_OK, { community_ready: given === undefined ? { ok: true } : { ok: true, version: given } }, TOPIC_OK);
    const view = hostNav(await H.boot(tools));
    openTopic(view);
    assert.equal(view.q('.zc-comp-env-preview').textContent, 'macOS · ZCode 4.2.1 · Plugin ' + expected, '回执版本 ' + String(given) + (why ? '（' + why + '）' : ''));
    fill(view, '#zc-comp-title', '版本收敛用标题');
    view.click('#zc-comp-publish');
    await flush();
    assert.equal(callsOf(view, 'community_topic')[0].input.body, sig({ plugin: expected, zcode: '4.2.1', os: 'macOS' }), '环境信息里的插件版本同收敛');
  }
});

/* ======================================================================
 * ⑤ 预览可改、载荷只含用户可见可编辑文本＋环境信息
 * ====================================================================== */
test('抽屉详情预览与正文一致、用户删改后载荷随之变化：载荷＝编辑器最终文本＋环境行', async () => {
  const view = hostNav(await boot());
  openTopic(view);
  const draft = '背景说明\n\n### 实际结果\n\n异常现象';
  fill(view, '#zc-comp-title', '手改的标题');
  fill(view, '#zc-comp-body', draft);
  const edited = draft.replace('\n### 实际结果\n', '') + '\n补一句现场说明';
  fill(view, '#zc-comp-body', edited);
  const realRender = view.zc.markdown.render;
  const seen = [];
  view.zc.markdown.render = (src) => { seen.push(src); return realRender(src); };
  view.q('.zc-drawer [data-comp-mode="preview"]').fire('click', {});
  const previewText = view.q('.zc-drawer .zc-comp-preview').textContent;
  const scratch = view.doc.createElement('div');
  scratch.appendChild(realRender(edited));
  assert.equal(previewText, scratch.textContent, '预览产物与正文直接渲染一致');
  assert.deepEqual(seen, [edited], '预览入参为正文原文、恰一次');
  view.q('.zc-drawer [data-comp-mode="write"]').fire('click', {});
  view.zc.markdown.render = realRender;
  assert.equal(view.el('zc-comp-body').value, edited, '切回编辑后文本原样保留（可继续改）');
  view.click('#zc-comp-publish');
  await flush();
  const calls = callsOf(view, 'community_topic');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, { title: '手改的标题', body: edited.trim() + '\n\n---\n' + sig(parts('macOS')), category: 'feedback', confirmed: true }, '载荷＝编辑器最终文本（去首尾空白）＋环境行');
  assert.ok(calls[0].input.body.indexOf('实际结果') < 0, '用户删掉的段落不再进载荷');
});

/* ======================================================================
 * ⑥ 状态复位
 * ====================================================================== */
test('离开抽屉或卸载重挂后环境开关复位（分类保留）：重开话题回到缺省勾选', async () => {
  const view = await boot();
  openTopic(view);
  checkEnv(view, false);
  assert.equal(view.el('zc-comp-env').checked, false, '可取消');
  pickCat(view, 'bug');
  view.click('#zc-comp-close');
  openTopic(view);
  assert.equal(view.el('zc-comp-env').checked, true, '关抽屉后重开回到缺省勾选');
  assert.equal(view.el('zc-comp-category').value, 'bug', '分类不在复位之列（只在发布成功后回 feedback）');
  checkEnv(view, false);
  assert.equal(view.el('zc-comp-env').checked, false, '同会话内可再取消');
  const entry = view.zc.modules.find((m) => m.name === 'composer');
  entry.module.unmount();
  entry.module.mount();
  openTopic(view);
  assert.equal(view.el('zc-comp-env').checked, true, '重挂后回到缺省勾选');
  assert.equal(view.el('zc-comp-category').value, 'feedback', '重挂后分类同样回缺省（unmount 全量复位）');
  assert.equal(view.el('zc-comp-body').value, '', '重挂后内存草稿清空');
});
