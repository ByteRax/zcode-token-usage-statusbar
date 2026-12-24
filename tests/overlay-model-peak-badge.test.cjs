const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* v482 模型选择器峰谷倍率徽标：11 分片
 * syncModelPeakBadges 的行级门控与徽标渲染。数据链（快照顶层 peak.glm_plan =
 * token_pricing.peak_snapshot_segment 生产、zusage include_peak 与 speed_history 同旗、
 * serve lean/远端子查询不带）由 tests/test_token_pricing.py 与
 * tests/test_statusbar_rate.py 锁定；本文件锁 DOM 语义。v575 起另锁闲时任务弹窗静默
 * （offpeak-edit-view 触发器回查整层跳过、主输入框不受影响、回查失败降级原行为）。 */

const slice = sliceOverlay('var ZU_PEAK_ROW_SEL', '/* ---------- v80 in-card 挂载');

const PLAN = 'account:bigmodel-individual-coding-plan';
const ROW_SEL = '[data-testid^="chat-model-select-item-"]';
/* v546 倒计时用固定时钟：北京 2026-12-02 14:14:43 → 18:00 收峰，剩 03:45:17 */
const NOW_MS = Date.parse('2026-12-02T14:14:43+08:00');
const NEXT_AT = Date.parse('2026-12-02T18:00:00+08:00') / 1000;
/* 节点/属性/文本写计数：性能门禁用（同秒零写、跨秒只写一个数字节点） */
const W = { create: 0, text: 0, attr: 0 };
/* v575 弹层 aria-labelledby → 触发器回查用的 id 注册表（makeCtx 每例清空） */
const idReg = new Map();

function el(tag) {
  W.create++;
  let txt = '';
  const node = {
    tagName: tag.toUpperCase(),
    children: [],
    className: '',
    style: { cssText: '' },
    attrs: {},
    listeners: {},
    parentNode: null,
    isConnected: true,
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    setAttribute(k, v) { v = String(v); if (this.attrs[k] !== v) W.attr++; this.attrs[k] = v; if (k === 'id') idReg.set(v, this); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    appendChild(c) { c.parentNode = this; this.children.push(c); },
    insertBefore(c, ref) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) this.children.push(c);
      else this.children.splice(idx, 0, c);
    },
    removeChild(c) { c.parentNode = null; this.children = this.children.filter(x => x !== c); },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    /* 只认本特性用到的选择器，其余抛错——防止实现漂移后被宽松桩掩成假绿 */
    closest(sel) {
      const key = sel === '[data-model-provider-key]' ? 'data-model-provider-key'
        : sel === '[role="menu"]' ? 'role'
        : sel === '[data-testid="offpeak-edit-view"]' ? 'data-testid'
        : null;
      if (!key) throw new Error('unexpected sel ' + sel);
      /* 属性选择器按「值相等」匹配（真实 closest 语义）；只判存在性会让
       * role="dialog" 等其它角色也命中，未来加祖先节点就会误判 */
      const want = key === 'role' ? 'menu' : key === 'data-testid' ? 'offpeak-edit-view' : null;
      let p = this.parentNode;
      while (p) {
        if (want ? p.attrs[key] === want : p.attrs[key] !== undefined) return p;
        p = p.parentNode;
      }
      return null;
    },
    querySelector(sel) {
      /* v575 起还要按弹层查残留横条，故多认一个属性选择器 */
      const attr = sel === '[data-zusage-peak]' ? 'data-zusage-peak'
        : sel === '[data-zusage-peak-banner]' ? 'data-zusage-peak-banner'
        : null;
      if (!attr) throw new Error('unexpected sel ' + sel);
      const stack = [this];
      while (stack.length) {
        const n = stack.pop();
        for (const c of n.children) {
          if (c.attrs[attr] !== undefined) return c;
          stack.push(c);
        }
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel !== 'span') throw new Error('unexpected sel ' + sel);
      const out = [];
      const walk = n => { for (const c of n.children) { if (c.tagName === 'SPAN') out.push(c); walk(c); } };
      walk(this);
      return out;
    },
  };
  Object.defineProperty(node, 'textContent', {
    get() { return txt; },
    set(v) { v = String(v); if (v !== txt) W.text++; txt = v; },
    enumerable: true,
  });
  return node;
}

/* 引擎行结构（ZCode 4.0.0 app.asar 取证）：行（button=providerMenu / div=Radix 普通下拉）
 * > 徽标容器 span.flex-1 > 名字 span[title]；分组容器带 data-model-provider-key=
 * "registry-provider:<providerId>"（行级门控第一段）。 */
function makeRow(opts) {
  const o = opts || {};
  const row = el(o.tag || 'button');
  row.attrs['data-testid'] = 'chat-model-select-item-' +
    (o.testidValue !== undefined ? o.testidValue : o.provider + '/' + o.name);
  const cont = el('span');
  cont.className = 'flex min-w-0 flex-1 items-center gap-1.5 text-left';
  const name = el('span');
  name.className = 'min-w-0 truncate';
  if (o.name !== undefined) { name.attrs['title'] = o.name; name.textContent = o.name; }
  cont.appendChild(name);
  row.appendChild(cont);
  if (o.provider) {
    const group = el('div');
    group.attrs['data-model-provider-key'] = 'registry-provider:' + o.provider;
    group.appendChild(row);
  }
  return row;
}

function findBadge(row) { return row.querySelector('[data-zusage-peak]'); }

/* 在任意子树里按属性名找节点（横条断言用；document.querySelector 在本夹具里默认缺席） */
function findIn(root, attr) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    for (const c of n.children) {
      if (c.attrs[attr] !== undefined) return c;
      stack.push(c);
    }
  }
  return null;
}

/* v575 闲时任务弹窗结构（app.asar 取证）：弹层 role=menu 被 Radix portal 到 body、行挂其中；
 * 触发器（带 id）留在弹窗根 [data-testid="offpeak-edit-view"] 内，弹层经 aria-labelledby
 * 指回它。inDialog=false 表示主输入框下拉——菜单结构同款、触发器不在弹窗内。带 provider
 * 分组的行整组入弹层（closest 链与真实 DOM 一致）。须在 makeCtx 之后调用（注册表按例清空）。 */
function makeMenu(rows, opts) {
  const o = opts || {};
  const menu = el('div');
  menu.attrs['role'] = 'menu';
  const trig = el('button');
  /* 必须走 setAttribute：el() 只在 setAttribute 里登记 idReg，直接写 attrs 会让
   * document.getElementById 查不到触发器，门控恒 false（v575 首版假绿的根因） */
  trig.setAttribute('id', o.triggerId || 'radix-test-trigger');
  menu.setAttribute('aria-labelledby', trig.attrs['id']);
  rows.forEach(r => menu.appendChild(r.parentNode || r));
  if (o.inDialog) {
    const dialog = el('div');
    dialog.attrs['data-testid'] = 'offpeak-edit-view';
    dialog.appendChild(trig);
    return { menu, trig, dialog };
  }
  return { menu, trig, dialog: null };
}

function makeCtx(rows, opts) {
  const o = opts || {};
  const seg = { is_peak: !!o.isPeak,
    next_change_at: o.nextChangeAt === undefined ? NEXT_AT : o.nextChangeAt,
    factors: [['glm-5.4', 0.67, 2.0], ['glm-5.3', 1.0, 3.0], ['glm-5.3-flash', 0.4, 1.2],
      ['glm-5.3-flashx', 1.0, 3.0]] };
  if (o.factorsV3) seg.factors_v3 = o.factorsV3;
  const data = o.data === undefined ? { peak: { glm_plan: seg } } : o.data;
  if (data && o.quota !== undefined) data.quota = o.quota;
  const clock = typeof o.clock === 'function' ? o.clock : () => (o.nowMs === undefined ? NOW_MS : o.nowMs);
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...a) { super(...(a.length ? a : [clock()])); }
    static now() { return clock(); }
  }
  idReg.clear();
  return {
    state: { data: data },
    inactive: () => false,
    effectiveQuotaProvider: () => (o.paneProvider === undefined ? '' : o.paneProvider),
    Date: FixedDate,
    document: {
      getElementById: (id) => idReg.get(id) || null,
      querySelectorAll(sel) {
        if (sel !== ROW_SEL) throw new Error('unexpected ' + sel);
        return rows;
      },
      querySelector: o.querySelector,
      createElement: tag => el(tag),
    },
  };
}

function run(ctx) {
  vm.runInNewContext(slice + '\nthis.__api = { syncModelPeakBadges, zuPeakFormat, zuPeakMatchFactor, zuPeakFamilyOk, zuPeakCountdown };', ctx);
  return ctx.__api;
}

test('门控通过的套餐行按当前时段挂徽标，未收录模型不显示（精确等值防子串误命中）', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const r53 = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });   // 普通下拉 Radix div 同样处理
  const rFlash = makeRow({ provider: PLAN, name: 'GLM-5.3-Flash' });
  const rFlashX = makeRow({ provider: PLAN, name: 'GLM-5.3-FlashX' });
  const rHigh = makeRow({ provider: PLAN, name: 'GLM-5.3-Highspeed' });
  const api = run(makeCtx([r54, r53, rFlash, rFlashX, rHigh], { isPeak: true }));
  api.syncModelPeakBadges();
  assert.equal(findBadge(r54).textContent, '2.00×');
  assert.equal(findBadge(r53).textContent, '3.00×');
  assert.equal(findBadge(rFlash).textContent, '1.20×');
  assert.equal(findBadge(rFlashX).textContent, '3.00×', '体验版独立键（flash×2.5）不串 flash 档');
  assert.equal(findBadge(rHigh), null);
  assert.equal(findBadge(r54).attrs['title'], '高峰 2.00× · 非高峰 0.67×（额度消耗倍率，高峰：周一至五 14:00–18:00）');
  assert.match(findBadge(r54).style.cssText, /margin-left:auto/);
  assert.match(findBadge(r54).style.cssText, /tabular-nums/);
});

test('非高峰时段显示低档值', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const api = run(makeCtx([r54], { isPeak: false }));
  api.syncModelPeakBadges();
  assert.equal(findBadge(r54).textContent, '0.67×');
  // 恒两位小数：0.67 本两位；2.00/3.00/1.00/1.20/0.40 见各用例
});

test('行级门控：非 GLM 计划族一律 no-op，绝不摘除他人已挂徽标', () => {
  const rApi = makeRow({ provider: 'bigmodel', name: 'GLM-5.4' });   // API key：无 account: 前缀
  const rOther = makeRow({ provider: 'account:openai-coding-plan', name: 'GLM-5.4' });
  const rStart = makeRow({ provider: 'account:zai-start-plan', name: 'GLM-5.4' });   // start-plan 无系数
  const foreign = el('span');
  foreign.setAttribute('data-zusage-peak', '1');
  foreign.textContent = '9×';
  rApi.children[0].appendChild(foreign);
  const api = run(makeCtx([rApi, rOther, rStart], { isPeak: true }));
  api.syncModelPeakBadges();
  assert.equal(findBadge(rOther), null);
  assert.equal(findBadge(rStart), null);
  assert.equal(findBadge(rApi), foreign, '门控不过的实例对既有徽标整体 no-op（防多实例互踩）');
  assert.equal(foreign.textContent, '9×');
});

test('分组祖先缺失时回退行 testid value 的 provider 段', () => {
  const row = makeRow({ testidValue: 'account:zai-team-coding-plan/GLM-5.4', name: 'GLM-5.4' });
  const api = run(makeCtx([row], { isPeak: true }));
  api.syncModelPeakBadges();
  assert.equal(findBadge(row).textContent, '2.00×');
});

test('行级两段都判不出时回退本 pane 身份', () => {
  const hit = makeRow({ testidValue: 'plain-model', name: 'GLM-5.4' });
  const api = run(makeCtx([hit], { isPeak: true, paneProvider: PLAN }));
  api.syncModelPeakBadges();
  assert.ok(findBadge(hit), 'pane 为 GLM 计划族时挂徽标');
  const miss = makeRow({ testidValue: 'plain-model', name: 'GLM-5.4' });
  const api2 = run(makeCtx([miss], { isPeak: true, paneProvider: 'account:anthropic-coding-plan' }));
  api2.syncModelPeakBadges();
  assert.equal(findBadge(miss), null, 'pane 非 GLM 计划族不挂');
});

test('React 复用行：同一徽标节点原位更新文本与 title，不重挂', () => {
  const row = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const ctx = makeCtx([row], { isPeak: true });
  const api = run(ctx);
  api.syncModelPeakBadges();
  const first = findBadge(row);
  assert.equal(first.textContent, '2.00×');
  ctx.state.data.peak.glm_plan.is_peak = false;               // 快照刷新翻档
  const nameSpan = row.children[0].children[0];
  nameSpan.attrs['title'] = 'GLM-5.3';                        // React 复用整行换名（含 testid）
  row.attrs['data-testid'] = 'chat-model-select-item-' + PLAN + '/GLM-5.3';
  api.syncModelPeakBadges();
  const second = findBadge(row);
  assert.equal(second, first, '原位更新同一节点');
  assert.equal(second.textContent, '1.00×');
  assert.match(second.attrs['title'], /高峰 3.00× · 非高峰 1.00×/);
});

test('模型不再命中（复用换名为未收录）时摘除徽标', () => {
  const row = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const ctx = makeCtx([row], { isPeak: true });
  const api = run(ctx);
  api.syncModelPeakBadges();
  assert.ok(findBadge(row));
  row.children[0].children[0].attrs['title'] = 'GLM-5.3-Highspeed';
  row.attrs['data-testid'] = 'chat-model-select-item-' + PLAN + '/GLM-5.3-Highspeed';
  api.syncModelPeakBadges();
  assert.equal(findBadge(row), null, '门控通过实例按数据失配摘除');
});

test('快照无 peak 段整体静默（旧 Python/非桌面链）', () => {
  const row = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const api = run(makeCtx([row], { data: { session: {} } }));
  api.syncModelPeakBadges();
  assert.equal(findBadge(row), null);
});

test('格式化与匹配工具函数', () => {
  const api = run(makeCtx([], {}));
  assert.equal(api.zuPeakFormat(2.0), '2.00×');
  assert.equal(api.zuPeakFormat(0.67), '0.67×');
  assert.equal(api.zuPeakFormat(1), '1.00×');
  assert.equal(api.zuPeakFormat(0.4), '0.40×');
  assert.equal(api.zuPeakFormat(1.2), '1.20×');
  const factors = [['glm-5.4', 0.67, 2.0], ['glm-5.3', 1.0, 3.0], ['glm-5.3-flash', 0.4, 1.2],
    ['glm-5.3-flashx', 1.0, 3.0]];
  assert.equal(api.zuPeakMatchFactor('GLM-5.3-Flash', factors)[2], 1.2);
  assert.equal(api.zuPeakMatchFactor('GLM-5.3-FlashX', factors)[1], 1.0, 'flashx 命中自身键（体验版）');
  /* 键身份断言：flashx 系数恰与 glm-5.3 同为 1.0/3.0，值断言杀不死「子串先命中 glm-5.3」
   * 类变异（变异审查缺口⑦）——必须锁返回条目的键 */
  assert.equal(api.zuPeakMatchFactor('GLM-5.3-FlashX', factors)[0], 'glm-5.3-flashx');
  assert.equal(api.zuPeakMatchFactor('GLM-5.3-Flash', factors)[0], 'glm-5.3-flash');
  assert.equal(api.zuPeakMatchFactor('GLM-5.3-Highspeed', factors), null);
  assert.equal(api.zuPeakFamilyOk('account:zai-team-coding-plan'), true);
  assert.equal(api.zuPeakFamilyOk('account:bigmodel-individual-coding-plan'), true);
  assert.equal(api.zuPeakFamilyOk('account:zai-start-plan'), false, 'start-plan 无官方系数');
  assert.equal(api.zuPeakFamilyOk('bigmodel'), false, 'API key 无 account: 前缀');
  assert.equal(api.zuPeakFamilyOk(''), false);
});

test('徽标自身 title 不被当模型名（防挂摘振荡）', () => {
  const row = makeRow({ testidValue: 'plain-model' });   // testid 无 / 段、名字 span 无 title 的漂移形态
  const cont = row.children[0];
  cont.children[0].textContent = 'GLM-5.4';
  const stale = el('span');
  stale.setAttribute('data-zusage-peak', '1');
  stale.setAttribute('title', '高峰 3.00× · 非高峰 1.00×（额度消耗倍率）');
  stale.textContent = '3.00×';
  cont.appendChild(stale);
  const api = run(makeCtx([row], { isPeak: true, paneProvider: PLAN }));
  api.syncModelPeakBadges();
  api.syncModelPeakBadges();   // 第二拍不复现「摘除→下拍重挂」振荡
  const badge = findBadge(row);
  assert.ok(badge, 'textContent 精确命中后徽标应稳定保留');
  assert.match(badge.attrs['title'], /周一至五/);
});

test('ZCode 4.0 冒号编码 testid（custom:account%3A...）无需祖先键或斜杠', () => {
  const row = makeRow({
    testidValue: 'custom:account%3Abigmodel-individual-coding-plan:GLM-5.4',
    title: 'GLM-5.4',
  });
  const api = run(makeCtx([row], { isPeak: false, paneProvider: '' }));
  api.syncModelPeakBadges();
  api.syncModelPeakBadges();
  const badge = findBadge(row);
  assert.ok(badge, '应从冒号格式解码出 account:bigmodel-individual-coding-plan 与 GLM-5.4');
  assert.equal(badge.textContent, '0.67×');
});

test('span 回退跳过外层容器 textContent 与能力徽标，优先取内层 title/叶子', () => {
  const row = makeRow({ testidValue: 'plain-model' });
  const cont = row.children[0];
  cont.textContent = 'GLM-5.3-Flash视觉';   // 模拟外层 span.flex-1 拼接后的 textContent
  cont.children[0].setAttribute('title', 'GLM-5.3-Flash');
  cont.children[0].textContent = 'GLM-5.3-Flash';
  const api = run(makeCtx([row], { isPeak: false, paneProvider: PLAN }));
  api.syncModelPeakBadges();
  api.syncModelPeakBadges();
  const badge = findBadge(row);
  assert.ok(badge, '应取内层 title 而非外层拼接 textContent');
  assert.equal(badge.textContent, '0.40×');
});

test('高峰期在模型列表上方挂载显著横条并带时段提示，翻档非高峰摘除且行徽标变色', () => {
  const panel = el('div');
  const search = el('div');
  const list = el('div');
  list.setAttribute('data-composer-model-list', '');
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  list.appendChild(r54);
  panel.appendChild(search);
  panel.appendChild(list);

  const findInPanel = (sel) => {
    const stack = [panel];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children) {
        if (sel === '[data-composer-model-list]' && c.attrs['data-composer-model-list'] !== undefined) return c;
        if (sel === '[data-zusage-peak-banner]' && c.attrs['data-zusage-peak-banner'] !== undefined) return c;
        stack.push(c);
      }
    }
    return null;
  };

  const opened = [];
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel });
  ctx.window = { zcode: { openExternal: (u) => opened.push(u) } };
  const api = run(ctx);
  api.syncModelPeakBadges();

  const banner = findInPanel('[data-zusage-peak-banner]');
  assert.ok(banner, '高峰期应在列表上方挂载横条');
  assert.equal(panel.children[1], banner, '横条应紧邻插入在模型列表正上方');
  assert.equal(panel.children[2], list);
  assert.match(banner.children[0].textContent, /当前为高峰期/);
  /* 右段：倒计时胶囊 + 后缀；旧静态词「高峰倍率生效中」永久移除 */
  const right = banner.children[1];
  assert.equal(right.className, 'zu-peak-banner-right');
  assert.equal(right.children[0].className, 'zu-peak-count');
  assert.equal(right.children[0].textContent, '03:45:17', '固定时钟下应为真实剩余 03:45:17');
  assert.equal(right.children[0].hidden, false);
  assert.equal(right.children[1].textContent, '后进入错峰折扣');
  assert.equal(right.children[1].hidden, false);
  assert.equal(right.children[3].hidden, true, 'S1 不显示等待文案');
  assert.ok(!banner.children.some(c => /倍率生效中/.test(c.textContent)), '旧右侧文案不得再渲染');
  assert.match(banner.attrs['title'], /周一至五 14:00–18:00/);
  const pop = banner.children[2];
  assert.equal(pop.className, 'zu-peak-pop');
  assert.match(pop.children[1].textContent, /周一至周五 14:00–18:00/);
  const docLink = pop.children[3];
  assert.equal(docLink.attrs['data-zusage-peak-doc'], '1');
  assert.match(docLink.textContent, /来源：BigModel 官方套餐用量说明/);
  let stopped = false;
  let prevented = false;
  docLink.listeners.click[0]({ stopPropagation: () => { stopped = true; }, preventDefault: () => { prevented = true; } });
  assert.ok(stopped && prevented, '点击来源链接应阻止冒泡与默认行为防关弹层');
  assert.deepEqual(opened, [
    'https://docs.bigmodel.cn/cn/coding-plan/notice/usage-revision#%E4%B8%89%E3%80%81%E5%8E%86%E5%8F%B2%E5%A5%97%E9%A4%90%E7%94%A8%E9%87%8F%E8%AF%B4%E6%98%8E%E5%A4%87%E6%9F%A5',
  ]);

  const badge = findBadge(r54);
  assert.match(badge.style.color, /--color-warning/);
  assert.equal(badge.style.fontWeight, '500');

  api.syncModelPeakBadges();
  assert.equal(findInPanel('[data-zusage-peak-banner]'), banner, '幂等重跑应复用同一横条节点');

  // 翻档为非高峰
  ctx.state.data.peak.glm_plan.is_peak = false;
  api.syncModelPeakBadges();
  assert.equal(findInPanel('[data-zusage-peak-banner]'), null, '非高峰期应摘除横条');
  assert.match(badge.style.color, /--color-foreground-subtle/);
  assert.equal(badge.style.fontWeight, '400');
});

/* ---------- v546 横条倒计时：纯函数 / 三态 / 幂等 / 复用 ---------- */

function bannerPanel(rows, opts) {
  const panel = el('div');
  const list = el('div');
  list.setAttribute('data-composer-model-list', '');
  rows.forEach(r => list.appendChild(r));
  panel.appendChild(list);
  const findInPanel = (sel) => {
    const stack = [panel];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children) {
        if (sel === '[data-composer-model-list]' && c.attrs['data-composer-model-list'] !== undefined) return c;
        if (sel === '[data-zusage-peak-banner]' && c.attrs['data-zusage-peak-banner'] !== undefined) return c;
        stack.push(c);
      }
    }
    return null;
  };
  return { panel, list, findInPanel };
}

test('倒计时纯函数：固定时钟、ceil 边界、总小时不取模、非法值与毫秒误传降级', () => {
  const api = run(makeCtx([], {}));
  const t = (sec, now) => api.zuPeakCountdown(sec, now);
  /* vm 沙箱对象跨 realm，deepStrictEqual 会比 Object.prototype，逐字段断言 */
  const cd = t(NEXT_AT, NOW_MS);
  assert.equal(cd.kind, 'countdown');
  assert.equal(cd.text, '03:45:17');
  // ceil：最后不足 1 秒仍显示 00:00:01；整秒与跨秒
  assert.equal(t(NEXT_AT, NEXT_AT * 1000 - 1001).text, '00:00:02');
  assert.equal(t(NEXT_AT, NEXT_AT * 1000 - 1000).text, '00:00:01');
  assert.equal(t(NEXT_AT, NEXT_AT * 1000 - 999).text, '00:00:01');
  assert.equal(t(NEXT_AT, NEXT_AT * 1000 - 1).text, '00:00:01');
  // 到点与越界 → expired（不出现 00:00:00 死循环 / 负值）
  assert.equal(t(NEXT_AT, NEXT_AT * 1000).kind, 'expired');
  assert.equal(t(NEXT_AT, NEXT_AT * 1000 + 1).kind, 'expired');
  assert.equal(t(NEXT_AT, NEXT_AT * 1000 + 3600000).kind, 'expired');
  // 小时后缀不取模 24
  assert.equal(t(NEXT_AT + 25 * 3600, NEXT_AT * 1000).text, '25:00:00');
  // 99:59:59 上限；超出与毫秒误传一律 unavailable
  assert.equal(t(NEXT_AT + 359999, NEXT_AT * 1000).text, '99:59:59');
  assert.equal(t(NEXT_AT + 360000, NEXT_AT * 1000).kind, 'unavailable');
  assert.equal(t(NOW_MS, NOW_MS).kind, 'unavailable', '毫秒当秒传 → 数量级异常');
  // 非法 deadline：缺失 / null / 0 / 负数 / 字符串 / NaN / Infinity / 非整数
  [undefined, null, 0, -1, '123', NaN, Infinity, -Infinity, 1.5, {}].forEach(v => {
    assert.equal(t(v, NOW_MS).kind, 'unavailable', String(v));
    assert.equal(t(v, NOW_MS).text, '');
  });
  // 非法 now
  [undefined, null, NaN, Infinity, 'x'].forEach(v => assert.equal(t(NEXT_AT, v).kind, 'unavailable', String(v)));
});

test('快照整体失去 peak 段：已挂横条降级暂不可用不冻结旧读数，无横条时静默', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const { findInPanel } = bannerPanel([r54]);
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel });
  const api = run(ctx);
  api.syncModelPeakBadges();
  const banner = findInPanel('[data-zusage-peak-banner]');
  assert.equal(banner.children[1].children[0].textContent, '03:45:17');

  ctx.state.data = { session: {} };   // 该帧没有 peak 段（旧 Python / 段构造瞬时异常）
  api.syncModelPeakBadges();
  assert.equal(findInPanel('[data-zusage-peak-banner]'), banner, '已挂横条保留');
  assert.equal(banner.children[1].hidden, true, '右段整段隐藏，不显示冻结的旧读数');
  assert.match(banner.attrs['title'], /暂不可用/);

  // 新峰段到达 → 原位恢复 S1
  ctx.state.data = { peak: { glm_plan: { is_peak: true, next_change_at: NEXT_AT,
    factors: [['glm-5.4', 0.67, 2.0]] } } };
  api.syncModelPeakBadges();
  assert.equal(banner.children[1].hidden, false);
  assert.equal(banner.children[1].children[0].textContent, '03:45:17');

  // 本来没有横条：缺段帧不建节点
  const r53 = makeRow({ provider: PLAN, name: 'GLM-5.3' });
  const p2 = bannerPanel([r53]);
  const api2 = run(makeCtx([r53], { data: { session: {} }, querySelector: p2.findInPanel }));
  W.create = 0;
  api2.syncModelPeakBadges();
  assert.equal(p2.findInPanel('[data-zusage-peak-banner]'), null, '旧 Python 页面保持静默');
  assert.equal(W.create, 0, '缺段且无横条时零建节点');
});

test('缺段降级不改来源链接、不加查询：V3 链接保留，旧页零 querySelector', () => {
  // V3 用户：建条时 docUrl 指 V3 文档，降级后点击来源仍应是 V3 文档（不被 S3 覆盖成历史页）
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const { findInPanel } = bannerPanel([r54]);
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel,
    factorsV3: [['glm-5.4', 0.5, 1.0]] });
  const opened = [];
  ctx.window = { zcode: { openExternal: u => opened.push(u) } };
  // v545 起未知版本默认 V2，本用例显式钉 V3 才有积分文档链接
  ctx.state.data.quota = { sources: { bigmodel: { plan: { version: 'V3' } } } };
  const api = run(ctx);
  api.syncModelPeakBadges();
  const banner = findInPanel('[data-zusage-peak-banner]');
  const link = banner.children[2].children[3];
  link.listeners.click[0]({ stopPropagation() { }, preventDefault() { } });
  assert.match(opened[0], /coding-plan\/overview/, 'V3 建条时指向积分文档');

  ctx.state.data = { session: {} };   // 缺段降级
  api.syncModelPeakBadges();
  link.listeners.click[0]({ stopPropagation() { }, preventDefault() { } });
  assert.match(opened[1], /coding-plan\/overview/, '降级不改来源链接');

  // 旧 Python 页面（从未建过横条）：缺段帧不产生任何 DOM 查询
  let queries = 0;
  const p2 = bannerPanel([]);
  const api2 = run(makeCtx([], { data: { session: {} }, querySelector: (sel) => { queries++; return p2.findInPanel(sel); } }));
  api2.syncModelPeakBadges();
  assert.equal(queries, 0, '没有横条时缺段路径零查询（保持旧页面每拍零成本）');
});

test('S2 到点转「时段更新中」：不翻 is_peak、不改行倍率，下一权威非峰帧照原逻辑摘条', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const { findInPanel } = bannerPanel([r54]);
  let nowMs = NEXT_AT * 1000 - 1000;
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel, clock: () => nowMs });
  const api = run(ctx);
  api.syncModelPeakBadges();

  let banner = findInPanel('[data-zusage-peak-banner]');
  let right = banner.children[1];
  assert.equal(right.children[0].textContent, '00:00:01');

  nowMs = NEXT_AT * 1000;   // 到点，但仍是同一帧峰快照
  api.syncModelPeakBadges();
  banner = findInPanel('[data-zusage-peak-banner]');
  right = banner.children[1];
  assert.equal(banner.children[0].textContent, '⚡ 时段更新中');
  assert.equal(right.children[0].textContent, '', '到点后不再显示 00:00:00');
  assert.equal(right.children[0].hidden, true);
  assert.equal(right.children[1].hidden, true, 'S2 隐藏长后缀');
  assert.equal(right.children[3].hidden, false, 'S2 显示「等待更新」');
  assert.equal(right.hidden, false, 'S2 右段整段保留');
  assert.match(banner.attrs['title'], /等待新快照/);
  assert.equal(ctx.state.data.peak.glm_plan.is_peak, true, '展示层过期不得改写权威 is_peak');
  const badge = findBadge(r54);
  assert.match(badge.style.color, /--color-warning/, '行倍率仍按权威峰档，不得自行翻低档');

  // 下一权威帧：非峰 → 摘条 + 倍率回灰
  ctx.state.data.peak.glm_plan.is_peak = false;
  api.syncModelPeakBadges();
  assert.equal(findInPanel('[data-zusage-peak-banner]'), null);
  assert.match(badge.style.color, /--color-foreground-subtle/);
});

test('S3 deadline 缺失/非法：保留峰状态、隐藏整段右侧，不渲染 NaN 或负值', () => {
  [0, null, 'x', NaN, -1, 1.5, NOW_MS].forEach(bad => {
    const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
    const { findInPanel } = bannerPanel([r54]);
    const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel, nextChangeAt: bad });
    const api = run(ctx);
    api.syncModelPeakBadges();
    const banner = findInPanel('[data-zusage-peak-banner]');
    assert.ok(banner, 'deadline 缺失也应保留峰状态横条：' + String(bad));
    assert.match(banner.children[0].textContent, /当前为高峰期/);
    assert.equal(banner.children[1].hidden, true, '右段整段隐藏：' + String(bad));
    assert.ok(!/NaN|Infinity|-/.test(banner.children[1].children[0].textContent), '不渲染 NaN/负值');
    assert.match(banner.attrs['title'], /暂不可用/);
  });
  // 字段整体缺失（旧/降级帧）
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const { findInPanel } = bannerPanel([r54]);
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel });
  delete ctx.state.data.peak.glm_plan.next_change_at;
  const api = run(ctx);
  api.syncModelPeakBadges();
  const banner = findInPanel('[data-zusage-peak-banner]');
  assert.match(banner.children[0].textContent, /当前为高峰期/);
  assert.equal(banner.children[1].hidden, true);
});

test('同秒 100 次对账零 DOM 写；跨秒只写同一数字节点，节点身份不变', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const { findInPanel } = bannerPanel([r54]);
  let nowMs = NOW_MS;
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel, clock: () => nowMs });
  const api = run(ctx);
  api.syncModelPeakBadges();
  const banner = findInPanel('[data-zusage-peak-banner]');
  const count = banner.children[1].children[0];
  assert.equal(count.textContent, '03:45:17');

  W.text = 0; W.attr = 0; W.create = 0;
  for (let i = 0; i < 100; i++) api.syncModelPeakBadges();
  assert.equal(W.create, 0, '同秒不得重建节点');
  assert.equal(W.text, 0, '同秒不得重复写文本');
  assert.equal(W.attr, 0, '同秒不得重复写属性');
  assert.equal(findInPanel('[data-zusage-peak-banner]'), banner, '横条节点身份不变');

  nowMs += 1000;   // 跨一秒
  W.text = 0; W.create = 0;
  api.syncModelPeakBadges();
  assert.equal(W.create, 0, '跨秒仍复用同一节点');
  assert.equal(W.text, 1, '跨秒只写一个数字文本');
  assert.equal(count.textContent, '03:45:16');
  assert.equal(banner.children[1].children[0], count, '数字节点身份不变');
});

test('新权威峰帧换 deadline：复用同一横条按新时刻重算；旧代节点缺子引用就地重建一次', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const { panel, list, findInPanel } = bannerPanel([r54]);
  let nowMs = NOW_MS;
  const ctx = makeCtx([r54], { isPeak: true, querySelector: findInPanel, clock: () => nowMs });
  const api = run(ctx);
  api.syncModelPeakBadges();
  const banner = findInPanel('[data-zusage-peak-banner]');
  assert.equal(banner.children[1].children[0].textContent, '03:45:17');

  // 新峰帧：切换点整体后移 1 小时
  ctx.state.data.peak.glm_plan.next_change_at = NEXT_AT + 3600;
  api.syncModelPeakBadges();
  assert.equal(findInPanel('[data-zusage-peak-banner]'), banner, '复用同一横条');
  assert.equal(banner.children[1].children[0].textContent, '04:45:17', '按新绝对时刻重算');

  // 模拟旧代（热重载前建的）横条：缺子引用 → 只重建一次
  panel.removeChild(banner);
  const legacy = el('div');
  legacy.setAttribute('data-zusage-peak-banner', '1');
  legacy.className = 'zu-peak-banner';
  const legacySub = el('span');
  legacySub.className = 'zu-peak-banner-sub';
  legacySub.textContent = '高峰倍率生效中';
  legacy.appendChild(legacySub);
  panel.insertBefore(legacy, list);

  W.create = 0;
  api.syncModelPeakBadges();
  const rebuilt = findInPanel('[data-zusage-peak-banner]');
  assert.notEqual(rebuilt, legacy, '缺子引用的旧节点被替换');
  assert.equal(legacy.parentNode, null);
  assert.match(rebuilt.children[0].textContent, /当前为高峰期/);
  assert.equal(rebuilt.children[1].children[0].textContent, '04:45:17');
  const created = W.create;
  assert.ok(created > 0, '首拍重建');
  W.create = 0;
  api.syncModelPeakBadges();
  assert.equal(W.create, 0, '重建后恢复幂等，不每拍重复建');
});

test('横条 anchor 回退：无 [data-composer-model-list] 时插在首条门控行之前', () => {
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const group = r54.parentNode;   // makeRow 建的分组容器（带 data-model-provider-key）
  const api = run(makeCtx([r54], { isPeak: true, querySelector: () => null }));
  api.syncModelPeakBadges();
  const banner = group.children.find(c => c.attrs['data-zusage-peak-banner'] !== undefined);
  assert.ok(banner, '回退挂到首条门控行父容器');
  assert.equal(group.children.indexOf(banner), group.children.indexOf(r54) - 1, '插在首条门控行之前');
});

test('非 GLM 弹层门控不过时对已有高峰横条保持 no-op 不摘除', () => {
  const panel = el('div');
  const list = el('div');
  list.setAttribute('data-composer-model-list', '');
  const rOther = makeRow({ provider: 'account:openai-coding-plan', name: 'GPT-5' });
  list.appendChild(rOther);
  const foreignBanner = el('div');
  foreignBanner.setAttribute('data-zusage-peak-banner', '1');
  panel.appendChild(foreignBanner);
  panel.appendChild(list);

  const findInPanel = (sel) => {
    if (sel === '[data-composer-model-list]') return list;
    if (sel === '[data-zusage-peak-banner]') return foreignBanner.parentNode ? foreignBanner : null;
    return null;
  };
  const api = run(makeCtx([rOther], { isPeak: false, querySelector: findInPanel }));
  api.syncModelPeakBadges();
  assert.equal(foreignBanner.parentNode, panel, '门控不过实例绝不摘除横条');
});

test('区分套餐版本：未知默认 V2 历史倍率，配置钉代际优先于订阅元数据，团队不被覆盖', () => {
  const factorsV3 = [
    ['glm-5.4', 0.5, 1.0],
    ['glm-5.3', 0.5, 1.0],
    ['glm-5.3-flash', 0.25, 0.5],
    ['glm-5.3-flashx', 0.5, 1.0],
  ];
  const panel = el('div');
  const list = el('div');
  list.setAttribute('data-composer-model-list', '');
  const r53 = makeRow({ provider: PLAN, name: 'GLM-5.3' });
  const r54 = makeRow({ provider: PLAN, name: 'GLM-5.4' });
  const rFlash = makeRow({ provider: PLAN, name: 'GLM-5.3-Flash' });
  list.appendChild(r53);
  list.appendChild(r54);
  list.appendChild(rFlash);
  panel.appendChild(list);
  const findInPanel = (sel) => {
    const stack = [panel];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children) {
        if (sel === '[data-composer-model-list]' && c.attrs['data-composer-model-list'] !== undefined) return c;
        if (sel === '[data-zusage-peak-banner]' && c.attrs['data-zusage-peak-banner'] !== undefined) return c;
        stack.push(c);
      }
    }
    return null;
  };
  const opened = [];
  // 1) 未知版本默认按 V2 历史套餐展示（宁可高估不低估；Flash 活动期 0.60×；来源 usage-revision）
  const ctx = makeCtx([r53, r54, rFlash], { isPeak: true, factorsV3, querySelector: findInPanel });
  ctx.state.data.peak.glm_plan.flash_promo = true;
  ctx.state.data.peak.glm_plan.factors[2] = ['glm-5.3-flash', 0.2, 0.6];   // 活动期 Python 侧已折算
  ctx.window = { zcode: { openExternal: (u) => opened.push(u) } };
  const api = run(ctx);
  api.syncModelPeakBadges();
  assert.equal(findBadge(r53).textContent, '3.00×');
  assert.equal(findBadge(r54).textContent, '2.00×');
  assert.equal(findBadge(rFlash).textContent, '0.60×');
  assert.match(findBadge(r53).attrs.title, /额度消耗倍率/);
  assert.match(findBadge(rFlash).attrs.title, /11\.24–1\.31 限时 5 折/);   // 日期段一并钉死：文案回退旧活动窗必红
  const banner = findInPanel('[data-zusage-peak-banner]');
  assert.ok(banner);
  banner.children[2].children[3].listeners.click[0]({ stopPropagation() {}, preventDefault() {} });
  assert.equal(opened[0], 'https://docs.bigmodel.cn/cn/coding-plan/notice/usage-revision#%E4%B8%89%E3%80%81%E5%8E%86%E5%8F%B2%E5%A5%97%E9%A4%90%E7%94%A8%E9%87%8F%E8%AF%B4%E6%98%8E%E5%A4%87%E6%9F%A5');

  // 2) 配置钉 v3（无订阅元数据）：切到 V3 积分口径（Flash 限时 0.50×），来源链接切 overview
  ctx.state.data.peak.glm_plan.version_override = 'v3';
  api.syncModelPeakBadges();
  assert.equal(findBadge(r53).textContent, '1.00×');
  assert.equal(findBadge(rFlash).textContent, '0.50×');
  assert.match(findBadge(r53).attrs.title, /V3 积分倍率/);
  banner.children[2].children[3].listeners.click[0]({ stopPropagation() {}, preventDefault() {} });
  assert.equal(opened[1], 'https://docs.bigmodel.cn/cn/coding-plan/overview#%E7%A7%AF%E5%88%86%E6%8A%B5%E6%89%A3%E8%AE%A1%E7%AE%97%E6%96%B9%E5%BC%8F');

  // 3) 钉值优先于订阅元数据（元数据 V2 被钉 v3 压过）
  ctx.state.data.quota = { sources: { bigmodel: { plan: { version: 'V2' } } } };
  api.syncModelPeakBadges();
  assert.equal(findBadge(r53).textContent, '1.00×');
  assert.match(findBadge(r53).attrs.title, /V3 积分倍率/);

  // 4) 钉值非法归空＝按元数据（V2 历史倍率原位恢复）
  ctx.state.data.peak.glm_plan.version_override = 'max';
  api.syncModelPeakBadges();
  assert.equal(findBadge(r53).textContent, '3.00×');
  assert.match(findBadge(r53).attrs.title, /V2 套餐倍率/);

  // 5) V1 元数据：同样按历史倍率展示（含 Flash 限时 5 折）
  ctx.state.data.peak.glm_plan.version_override = '';
  ctx.state.data.quota = { sources: { bigmodel: { plan: { version: 'V1' } } } };
  api.syncModelPeakBadges();
  assert.equal(findBadge(r53).textContent, '3.00×');
  assert.match(findBadge(r53).attrs.title, /V1 套餐倍率/);
  assert.ok(findInPanel('[data-zusage-peak-banner]'));

  // 6) 团队套餐（providerId 含 team）：钉 v3 不覆盖团队表
  const rTeam = makeRow({ provider: 'account:bigmodel-team-coding-plan', name: 'GLM-5.3' });
  const ctxTeam = makeCtx([rTeam], { isPeak: true, factorsV3 });
  ctxTeam.state.data.peak.glm_plan.version_override = 'v3';
  const apiTeam = run(ctxTeam);
  apiTeam.syncModelPeakBadges();
  assert.equal(findBadge(rTeam).textContent, '3.00×');
  assert.match(findBadge(rTeam).attrs.title, /团队套餐倍率/);

  // 7) 段内无 factors（残缺/未知产线段，防御分支——真实历史段恒含 factors）：未知
  //    版本回退 factors_v3 而非摘徽标（变异审查 G：此分支曾被证零覆盖）
  const rOld = makeRow({ provider: PLAN, name: 'GLM-5.3' });
  const ctxOld = makeCtx([rOld], { isPeak: true, factorsV3 });
  delete ctxOld.state.data.peak.glm_plan.factors;
  const apiOld = run(ctxOld);
  apiOld.syncModelPeakBadges();
  assert.equal(findBadge(rOld).textContent, '1.00×');
  assert.match(findBadge(rOld).attrs.title, /V3 积分倍率/);
});

test('倒计时不引入任何新刷新源：11 分片无 timer / observer / rAF / 网络 / 全局监听', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '../src/overlay/11-model-peak-factor-badge.js'), 'utf8');
  const banned = ['setInterval', 'setTimeout', 'MutationObserver', 'requestAnimationFrame',
    'fetch(', 'XMLHttpRequest', 'document.addEventListener', 'window.addEventListener'];
  for (const api of banned) {
    assert.equal(src.indexOf(api), -1, '11 分片不得出现 ' + api + '（倒计时只复用 heavy/hcObserver）');
  }
});

test('窄宽降级阈值锁定为实测固有宽度（21em 换短后缀 / 17em 只留状态+时间）', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '../src/overlay/06-instance-dom-and-styles.js'), 'utf8');
  assert.ok(css.indexOf('@container zupeak (max-width:21em)') >= 0, '长后缀档阈值应为 21em（249px/20.75em 实测 + 余量）');
  assert.ok(css.indexOf('@container zupeak (max-width:17em)') >= 0, '短后缀档阈值应为 17em（201px/16.75em 实测 + 余量）');
  assert.equal(css.indexOf('max-width:23em'), -1, '23em 会在真实默认 288px 弹层之外过早降级');
  assert.equal(css.indexOf('max-width:19em'), -1, '19em 会在短后缀仍可容纳时就整段隐藏');
});

/* ---------- v575 闲时任务弹窗静默 ---------- */

test('v575 闲时任务弹窗：触发器在 offpeak-edit-view 内的弹层整层静默（不挂徽标、不建横条）', () => {
  /* 行必须本身是门控通过者（带 provider 分组），否则「无徽标」会由 zuPeakFamilyOk 提前
   * continue 造成，锁不住 zuPeakOffPeakSuppressed（v575 首版假绿的第二个根因） */
  const r53 = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  let root = null;
  const ctx = makeCtx([r53], {
    isPeak: true,
    querySelector: (sel) => (sel === '[data-zusage-peak-banner]' && root) ? findIn(root, 'data-zusage-peak-banner') : null,
  });
  const { menu } = makeMenu([r53], { inDialog: true });
  root = menu;
  const api = run(ctx);
  api.syncModelPeakBadges();
  assert.equal(findBadge(r53), null, '闲时弹窗行不得挂徽标');
  assert.equal(findIn(menu, 'data-zusage-peak-banner'), null, '闲时弹窗不得建高峰横条');
});

test('v575 主输入框下拉：菜单结构同款、触发器不在闲时弹窗内，徽标照常', () => {
  const r53 = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  const ctx = makeCtx([r53], { isPeak: true });
  makeMenu([r53], { inDialog: false });
  const api = run(ctx);
  api.syncModelPeakBadges();
  const badge = findBadge(r53);
  assert.ok(badge, '主输入框下拉照常挂徽标');
  assert.equal(badge.textContent, '3.00×');
});

test('v575 回查失败降级：无 aria-labelledby / 触发器查不到，按原行为注入（引擎改版静默失效）', () => {
  const r1 = makeRow({ provider: PLAN, name: 'GLM-5.4', tag: 'div' });
  const r2 = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  const ctx = makeCtx([r1, r2], { isPeak: true });
  const menu1 = el('div');
  menu1.attrs['role'] = 'menu';
  menu1.appendChild(r1.parentNode);   // 无 aria-labelledby
  const menu2 = el('div');
  menu2.attrs['role'] = 'menu';
  menu2.setAttribute('aria-labelledby', 'radix-missing');   // getElementById 落空
  menu2.appendChild(r2.parentNode);
  const api = run(ctx);
  api.syncModelPeakBadges();
  assert.ok(findBadge(r1), '无 aria-labelledby 应按原行为注入');
  assert.equal(findBadge(r1).textContent, '2.00×');
  assert.ok(findBadge(r2), '触发器查不到应按原行为注入');
  assert.equal(findBadge(r2).textContent, '3.00×');
});

test('v575 抑制行上的上一代残留徽标与弹层残留横条就地摘除（热重载恰逢弹窗打开）', () => {
  const r = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  const ctx = makeCtx([r], { isPeak: true });
  const { menu } = makeMenu([r], { inDialog: true });
  /* 造上一代残留：行内旧徽标 + 弹层内旧横条 */
  const oldBadge = el('span');
  oldBadge.setAttribute('data-zusage-peak', '1');
  oldBadge.textContent = '3.00×';
  r.children[0].appendChild(oldBadge);
  const oldBar = el('div');
  oldBar.setAttribute('data-zusage-peak-banner', '1');
  menu.appendChild(oldBar);
  assert.ok(findBadge(r), '前置：残留徽标存在');
  const api = run(ctx);
  api.syncModelPeakBadges();
  assert.equal(findBadge(r), null, '抑制行上的残留徽标应被摘除');
  assert.equal(findIn(menu, 'data-zusage-peak-banner'), null, '弹层内残留横条应被摘除');
});

test('v575 缺段降级重建不把横条重锚到被抑制行（兜底循环过门）', () => {
  const r = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  const group = r.parentNode;            // makeRow 的 provider 分组包装
  const host = el('div');                // 主输入框侧容器：横条会被插到这里
  host.appendChild(group);
  let root = host;
  const ctx = makeCtx([r], {
    isPeak: true,
    querySelector: (sel) => (sel === '[data-zusage-peak-banner]') ? findIn(root, 'data-zusage-peak-banner') : null,
  });
  const api = run(ctx);
  /* 1) 行不在闲时弹层：正常建出徽标与横条 */
  api.syncModelPeakBadges();
  const bar = findIn(host, 'data-zusage-peak-banner');
  assert.ok(findBadge(r), '前置：正常建徽标');
  assert.ok(bar, '前置：正常建横条');
  /* 2) 横条留在 host（不随行迁移），行挪进闲时弹层；删掉代际子引用逼出重建分支 */
  if (bar.parentNode) bar.parentNode.removeChild(bar);
  host.appendChild(bar);
  host.removeChild(group);
  const { menu } = makeMenu([group], { inDialog: true });
  root = host;
  delete bar.__zuPeakLead;
  delete bar.__zuPeakRight;
  /* 3) 快照失去 peak 段 → 走缺段降级重建（旧的缺失子引用横条不可复用） */
  delete ctx.state.data.peak;
  api.syncModelPeakBadges();
  assert.equal(findIn(menu, 'data-zusage-peak-banner'), null, '兜底重建不得把横条插进闲时弹层');
  assert.equal(findIn(host, 'data-zusage-peak-banner'), bar, '横条应留在原处、不被重锚');
});

test('v575 多 id aria-labelledby：任一枚触发器在弹窗内即抑制（ARIA 规范允许空格分隔）', () => {
  const r = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  const ctx = makeCtx([r], { isPeak: true });
  const { menu } = makeMenu([r], { inDialog: true, triggerId: 'radix-real-trigger' });
  /* Radix 只写单个 id；这里模拟宿主/引擎后续把它写成「无关 id + 真正触发器 id」 */
  menu.setAttribute('aria-labelledby', 'radix-some-label radix-real-trigger');
  const api = run(ctx);
  api.syncModelPeakBadges();
  assert.equal(findBadge(r), null, '多 id 中任一枚触发器在弹窗内都应抑制');
});

test('v575 回查抛错 fail-open：closest 异常时按原行为注入（catch 不得改判静默）', () => {
  /* 变异 F 的杀手：catch 分支若返回 true，会把「回查失败」误判成「闲时弹窗」，
   * 导致主输入框下拉整体静默。实现契约是任一环失败都回到原行为 */
  const r = makeRow({ provider: PLAN, name: 'GLM-5.3', tag: 'div' });
  const ctx = makeCtx([r], { isPeak: true });
  r.closest = () => { throw new Error('boom'); };
  const api = run(ctx);
  api.syncModelPeakBadges();
  const badge = findBadge(r);
  assert.ok(badge, '回查异常应按原行为注入徽标');
  assert.equal(badge.textContent, '3.00×');
});
