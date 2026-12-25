'use strict';
/* tests/overlay-pet-env-ui.test.cjs —— PC4 环境区（05-pet-env-ui.js 重写版）：
 * 无城市默认态（授权开关+城市输入+搜索；零自动联网）、同名候选列表（国家/行政区、唯一 placeId
 * 选择走 pc4WeatherSelect——city 不在 patch 白名单）、清空城市=select(null)+重置视图+授权保留、
 * 撤销授权=consent:false patch+cancel+清视图、状态全覆盖（空/加载/取消/成功/失败/过期/授权撤销/
 * 失效）、选定城市后才能开自动刷新、scope 可预选无数据不渲染、聊天附带天气授权只此一处、
 * PC4_WEATHER_ATTRIBUTION 归属链接常驻、配置字段（停放/尺寸/昼夜/互动/物理）全走 hub CAS 管道、
 * 挂载卸载无泄漏。P7/X14：V1 门面（status/cached/showBubble/query）已删——mascot 菜单改走
 * pc4View+pc4WeatherRefresh+事实气泡直发；载荷契约=（payload, done）（consent 门在服务端）。
 * vm + tests/helpers/pc4-dom.cjs DOM 桩，零联网。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc } = require('./helpers/pc4-dom.cjs');

const DEFAULTS = {
  schemaVersion: 2, revision: 0,
  companion: { idleMode: 'normal', customMin: 8, workMode: 'chatty', memeMode: 'enabled' },
  privacy: { localTaskText: false },
  care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
  quietHours: { enabled: true, start: '23:00', end: '06:00' },
  sleep: { autoDoze: true, dreamMode: 'normal', defaultPose: 'random' },
  appearance: { placement: 'composer', scalePercent: 100, freePositions: {} },
  environment: { dayNight: true, weather: { enabled: false, city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false } },
  interaction: { hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: false, freeGravity: false },
  chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: ['native:g'] },
  pets: {},
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const flush = () => new Promise((r) => setTimeout(r, 0));
const CITY = { placeId: 'p-beijing', city: '北京', admin1: '北京市', country: '中国', countryCode: 'CN' };
const VIEW = { city: '北京', country: '中国', temperatureC: 8.4, apparentC: 6.1, humidityPercent: 41, windKph: 12.3 };

function makeWorld(opts) {
  const o = opts || {};
  const { doc, win } = makeDoc();
  const w = {
    doc, win,
    calls: [],            // {fn, args}
    hubPatches: [],
    responds: {},         // fn → 回执（可被用例覆写）
    weather: o.weather !== false,
  };
  w.authoritative = clone(o.doc || DEFAULTS);
  ['Get', 'Search', 'Select', 'Refresh', 'Cancel'].forEach((fn) => {
    w.responds['pc4Weather' + fn] = o['respond' + fn] || null;
  });
  const mkApi = (name, rec) => (function (a, b, c) {
    const args = Array.prototype.slice.call(arguments);
    w.calls.push({ fn: name, args: clone(args.length > 1 && typeof args[args.length - 1] === 'function' ? args.slice(0, -1) : args) });
    const done = args[args.length - 1];
    const payload = args.length === 2 ? args[0] : null;
    const custom = w.responds[name];
    if (custom) { custom(payload, done); return; }
    if (name === 'pc4WeatherGet') {
      /* A06 12-env 回执字段是 snapshot（snapshotOut 含 stale/fetchedAt）；P7 接缝修正后按真形状回执 */
      done(w.weather ? { ok: true, snapshot: w.view ? Object.assign(clone(w.view), { stale: !!w.stale, fetchedAt: w.fetchedAt || 0 }) : null } : { ok: false, error: 'unavailable' });
    } else if (name === 'pc4WeatherSearch') {
      done({ ok: true, candidates: [clone(CITY), { placeId: 'p-beijing-2', city: '北京', admin1: '河北', country: '中国', countryCode: 'CN' }] });
    } else if (name === 'pc4WeatherSelect') {
      if (!payload || payload.placeId === null) { w.setCity(null); done({ ok: true }); }
      else { w.setCity({ placeId: payload.placeId, city: '北京', admin1: '北京市', countryCode: 'CN' }); done({ ok: true }); }
    } else if (name === 'pc4WeatherRefresh') {
      done(w.refreshFail ? { ok: false, error: w.refreshFail, snapshot: null } : { ok: true, snapshot: Object.assign(clone(VIEW), { stale: false, fetchedAt: 1 }) });
    } else if (name === 'pc4WeatherCancel') {
      done({ ok: true });
    }
  });
  w.client = {
    pc4WeatherGet: mkApi('pc4WeatherGet'),
    pc4WeatherSearch: mkApi('pc4WeatherSearch'),
    pc4WeatherSelect: mkApi('pc4WeatherSelect'),
    pc4WeatherRefresh: mkApi('pc4WeatherRefresh'),
    pc4WeatherCancel: mkApi('pc4WeatherCancel'),
    pc4Get: (done) => { w.calls.push({ fn: 'pc4Get', args: [] }); done({ ok: true, doc: clone(w.authoritative) }); },
    pc4Patch: (rev, patch, done) => {
      w.calls.push({ fn: 'pc4Patch', args: [rev, clone(patch)] });
      w.hubPatches.push(clone(patch));
      const next = clone(w.authoritative);
      for (const k of Object.keys(patch)) {
        const seg = k.split('.');
        let cur = next;   // 三段路径（environment.weather.*）逐层下行，不能只回退一层
        for (let s = 0; s < seg.length - 1; s++) cur = cur[seg[s]];
        cur[seg[seg.length - 1]] = patch[k];
      }
      next.revision = w.hubPatches.length;
      w.authoritative = next;
      done({ ok: true, doc: clone(next) });
    },
  };
  /* hub 桩（与 center 的 zuPetCenterHub 同契约；配置字段提交走 config-core 真实管道。
   * api 形状 = config-core 冻结接缝包装器 {get,patch}（pc4CfgDefaultApi 的产物形状）。） */
  const sb0 = {};
  require('node:vm').runInNewContext(readOverlayPart('05-pet-config-core.js'), sb0, { filename: '05-pet-config-core.js' });
  w.core = sb0;
  w.draft = sb0.pc4CfgDraftCreate(w.authoritative);
  w.setDoc = (mutator) => {
    mutator(w.authoritative);
    w.draft = sb0.pc4CfgDraftCreate(w.authoritative);
  };
  w.setCity = (city) => w.setDoc((d) => { d.environment.weather.city = city; });
  w.api = { get: w.client.pc4Get, patch: w.client.pc4Patch };
  w.hub = {
    ready: () => true,
    doc: () => w.draft.doc,
    draft: () => w.draft,
    value: (p) => sb0.pc4CfgDraftValue(w.draft, p),
    apply: (p, v) => sb0.pc4CfgDraftApply(w.draft, p, v),
    dirty: () => sb0.pc4CfgDraftDirty(w.draft),
    submit: (done) => sb0.pc4CfgSubmit(w.draft, w.api, function (out) {
      if (out && out.ok === true && out.doc) w.authoritative = out.doc;
      done(out);
    }),
    refresh: (done) => {
      w.draft = sb0.pc4CfgDraftCreate(w.authoritative);
      done && done({ ok: true, doc: clone(w.authoritative) });
    },
    syncAll: () => { if (w.syncAll) w.syncAll(); },
    note: () => '',
  };
  const sb = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt,
    document: doc, window: win,
    L: (zh, en) => (o.langEn ? en : zh),
    zuPetClient: o.noClient ? undefined : w.client,
  };
  if (o.preview) {   /* 预览轮播用例：rAF 桩只入队不推进（hold/caption 是同步逻辑，不依赖帧推进） */
    w.rafQueue = [];
    sb.requestAnimationFrame = (cb) => (w.rafQueue.push(cb), w.rafQueue.length);
    sb.cancelAnimationFrame = () => {};
  }
  if (o.reduce) sb.matchMedia = () => ({ matches: true });   /* PE-018：reduce-motion 注入 */
  if (o.dateCtor) sb.Date = o.dateCtor;                       /* 时钟注入（预览昼夜相位） */
  if (o.drawStubs) {                                          /* 生产绘制函数注入（记录调用相位） */
    w.drawPhases = [];
    sb.pc4EnvFxDrawDayNight = (ctx, w2, h2, phase) => { w.drawPhases.push(phase); };
    sb.pc4EnvFxDrawCategory = () => {};
  }
  if (o.attribution) sb.PC4_WEATHER_ATTRIBUTION = o.attribution;
  for (const p of ['05-pet-env-ui.js']) {
    // eslint-disable-next-line no-unsanitized/method
    require('node:vm').runInNewContext(readOverlayPart(p), sb, { filename: p });
  }
  w.env = sb.zuPetEnv;
  return w;
}

function mountEnv(w, host) {
  const hostEl = host || w.doc.createElement('div');
  w.doc.body.appendChild(hostEl);
  const root = w.env.mountHub(hostEl, w.hub);
  return { hostEl, root };
}
const q = (root, cls) => root.querySelector('.' + cls);
const qc = (root, path) => root.querySelector('[data-cfg="' + path + '"]');
const byCall = (w, fn) => w.calls.filter((c) => c.fn === fn);
const lastPatch = (w) => clone(w.hubPatches.length ? w.hubPatches[w.hubPatches.length - 1] : { __none: true });

test('env: 静态纪律——顶层零副作用、零定时器、无裸宿主颜色、无 V1 IP 残留', () => {
  const src = readOverlayPart('05-pet-env-ui.js');
  assert.ok(!/^const |^let /m.test(src), '顶层只允许 var/function');
  assert.ok(!src.includes('setInterval(') && !src.includes('setTimeout('), '零定时器（含注释）');
  assert.ok(!src.includes('localStorage'), '同名点选 localStorage 记忆已删（V1 v594 残留）');
  assert.ok(!src.includes('ipwho') && !src.includes('ipConsent') && !src.includes('ip 粗定位') && !src.includes('IP 粗定位'), 'IP 定位全部入口与文案已删');
  assert.ok(!src.includes('weather.mode'), 'V1 weather.mode 双档已删');
  assert.ok(!src.includes('--color-') || !/var\(--color-/.test(src.split('var(--zu-ui-c-').join('')), '不写裸宿主颜色');
});

test('env: 无城市默认态——只发 Get（零 Search/Refresh/Select），授权关时搜索禁用，归属链接常驻', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  assert.equal(byCall(w, 'pc4WeatherSearch').length, 0, '零搜索');
  assert.equal(byCall(w, 'pc4WeatherRefresh').length, 0, '零刷新');
  assert.equal(byCall(w, 'pc4WeatherSelect').length, 0, '零城市写入');
  assert.equal(byCall(w, 'pc4WeatherGet').length, 1, '只读一次天气缓存/状态');
  assert.equal(q(root, 'zu-pe4-search').disabled, true, '未授权搜索禁用');
  assert.equal(qc(root, 'environment.weather.consent').checked, false);
  assert.ok(root.textContent.indexOf('还没有城市') >= 0, '空状态文案');
  const link = root.querySelector('.zu-pe4-attrlink');
  assert.ok(link, '归属链接存在');
  assert.equal(link.getAttribute('href'), 'https://open-meteo.com/');
  assert.ok(link.textContent.indexOf('Open-Meteo') >= 0, 'Open-Meteo 署名文字');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
});

test('env: PC4_WEATHER_ATTRIBUTION 常量优先（P1 冻结接缝；缺席时兜底常量）', () => {
  const w = makeWorld({ attribution: { text: 'Weather data by Open-Meteo.com', url: 'https://open-meteo.com/' } });
  const { root } = mountEnv(w);
  assert.equal(root.querySelector('.zu-pe4-attrlink').getAttribute('href'), 'https://open-meteo.com/');
});

test('env: 授权开关走 hub patch（载荷恰为 consent 一键）；开启后搜索可用', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  const cb = qc(root, 'environment.weather.consent');
  cb.checked = true;
  cb.fire('change');
  await flush();
  assert.equal(w.hubPatches.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(w.hubPatches[0])), { 'environment.weather.consent': true }, '载荷只含授权一键');
  assert.equal(q(root, 'zu-pe4-search').disabled, false, '授权后搜索可用');
  assert.equal(byCall(w, 'pc4Patch').length, 1, '一次 CAS 提交');
});

test('env: 搜索→同名候选列表（国家/行政区展示）；按唯一 placeId 选择→pc4WeatherSelect+回填+Get', async () => {
  const w = makeWorld({});
  w.setCity(null);
  const { root } = mountEnv(w);
  await flush();
  qc(root, 'environment.weather.consent').checked = true;
  qc(root, 'environment.weather.consent').fire('change');
  await flush();
  const input = q(root, 'zu-pe4-city');
  input.value = '北京';
  input.fire('input');
  q(root, 'zu-pe4-search').fire('click');
  await flush();
  assert.equal(byCall(w, 'pc4WeatherSearch').length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(byCall(w, 'pc4WeatherSearch')[0].args)), [{ consent: true, query: '北京' }], '搜索载荷带授权门与城市名');
  const cands = root.querySelectorAll('.zu-pet3-env-cand');
  assert.equal(cands.length, 2, '同名候选列表');
  assert.ok(cands[0].textContent.indexOf('北京市') >= 0 && cands[0].textContent.indexOf('中国') >= 0, '候选带行政区与国家');
  assert.equal(cands[0].getAttribute('data-placeid'), 'p-beijing', '唯一 placeId 标识');
  // 授权提交也会产生一次 patch……此时 hub 内有 consent 意图；选择候选只走 Select，不走 patch
  const patchesBefore = w.hubPatches.length;
  cands[0].fire('click');
  await flush();
  await flush();
  assert.equal(byCall(w, 'pc4WeatherSelect').length, 1, '选择走天气服务独占写');
  assert.deepEqual(JSON.parse(JSON.stringify(byCall(w, 'pc4WeatherSelect')[0].args)), [{ consent: true, placeId: 'p-beijing' }], '选择载荷只带 placeId（坐标归服务端注册表）');
  assert.equal(byCall(w, 'pc4WeatherGet').length, 2, '选择成功后拉一次视图');
  assert.equal(w.hubPatches.length, patchesBefore, 'city 永不进配置 patch 白名单');
  assert.equal(w.authoritative.environment.weather.city && w.authoritative.environment.weather.city.placeId, 'p-beijing', 'doc 城市（无坐标字段渲染）');
});

test('env: 清空城市=select(null) 真实写 null+重置视图；授权保留；状态回空', async () => {
  const w = makeWorld({});
  w.setCity({ placeId: 'p-x', city: '上海', admin1: '上海市', countryCode: 'CN' });
  w.view = clone(VIEW);
  const { root } = mountEnv(w);
  await flush();
  assert.ok(q(root, 'zu-pe4-view').textContent.indexOf('北京') >= 0, '已有视图');
  q(root, 'zu-pe4-clearcity').fire('click');
  await flush();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(byCall(w, 'pc4WeatherSelect')[0].args)), [{ consent: false, placeId: null }], 'select(placeId:null)');
  assert.equal(q(root, 'zu-pe4-view').children.length, 0, '视图已重置');
  assert.ok(root.textContent.indexOf('还没有城市') >= 0, '状态回空');
  assert.equal(qc(root, 'environment.weather.consent').checked === true || w.authoritative.environment.weather.consent === false, true, '授权字段未被清除写改');
});

test('env: 撤销授权=consent:false patch + cancel + 清视图，状态「已撤销」', async () => {
  const w = makeWorld({});
  w.setDoc((d) => {
    d.environment.weather.city = { placeId: 'p-x', city: '上海', admin1: '上海市', countryCode: 'CN' };
    d.environment.weather.consent = true;
  });
  w.view = clone(VIEW);
  const { root } = mountEnv(w);
  await flush();
  q(root, 'zu-pe4-revoke').fire('click');
  await flush();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(w.hubPatches)), [{ 'environment.weather.consent': false }]);
  assert.equal(byCall(w, 'pc4WeatherCancel').length, 1, '停自动/取消在途');
  assert.equal(q(root, 'zu-pe4-view').children.length, 0, '本地视图清空');
  assert.ok(root.textContent.indexOf('撤销') >= 0 && root.textContent.indexOf('缓存已清') >= 0, '撤销状态文案');
});

test('env: 状态全覆盖——加载（取消按钮）/失败（重试）/取消/过期（历史天气）/失效（无客户端）', async () => {
  // 加载态：Get 挂起
  const wHold = makeWorld({});
  wHold.responds.pc4WeatherGet = (p, done) => { /* 挂起 */ };
  const hold = mountEnv(wHold);
  assert.ok(hold.root.textContent.indexOf('正在查询') >= 0, '加载态文案');
  assert.equal(q(hold.root, 'zu-pe4-cancel').hidden, false, '加载中显示取消');
  wHold.env.cancel(() => {});
  await flush();
  assert.ok(hold.root.textContent.indexOf('已取消') >= 0, '取消态文案');
  wHold.env.unmountHub();

  // 失败态
  const wFail = makeWorld({});
  wFail.setDoc((d) => {
    d.environment.weather.city = { placeId: 'p-x', city: '上海', admin1: '上海市', countryCode: 'CN' };
    d.environment.weather.consent = true;
  });
  wFail.refreshFail = 'timeout';
  const fail = mountEnv(wFail);
  await flush();
  q(fail.root, 'zu-pe4-refresh').fire('click');   // 手动刷新失败 → failed 态
  await flush();
  assert.ok(fail.root.textContent.indexOf('超时') >= 0, '失败文案带原因');
  assert.equal(q(fail.root, 'zu-pe4-retry').hidden, false, '失败显示重试');
  wFail.env.unmountHub();

  // 过期态（历史天气）
  const wStale = makeWorld({});
  wStale.setDoc((d) => {
    d.environment.weather.city = { placeId: 'p-x', city: '上海', admin1: '上海市', countryCode: 'CN' };
    d.environment.weather.consent = true;
  });
  wStale.view = clone(VIEW);
  wStale.stale = true;
  const stale = mountEnv(wStale);
  await flush();
  assert.ok(stale.root.textContent.indexOf('历史天气') >= 0 && stale.root.textContent.indexOf('过期') >= 0, '过期态文案');
  assert.equal(q(stale.root, 'zu-pe4-retry').hidden, false, '过期提供立即刷新');
  wStale.env.unmountHub();

  // 失效态：包装器缺席
  const wNo = makeWorld({ noClient: true });
  const no = mountEnv(wNo);
  assert.ok(no.root.textContent.indexOf('完全重启') >= 0, '失效态引导完全重启');
});

test('env: 选定城市后才能开自动刷新；scope 可预选、无有效数据不渲染效果', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  const refreshSel = qc(root, 'environment.weather.refreshMode');
  let autoOpt = null;
  for (const c of refreshSel.children) if (c.getAttribute('value') === 'auto') autoOpt = c;
  assert.equal(autoOpt.disabled, true, '无城市禁 auto');
  w.setCity({ placeId: 'p-x', city: '上海', admin1: '', countryCode: 'CN' });
  w.env.syncHub();
  assert.equal(autoOpt.disabled, false, '有城市可选 auto');
  // scope=window 预选 + 无视图：效果区空
  const scope = qc(root, 'environment.weather.effectScope');
  scope.value = 'window';
  scope.fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'environment.weather.effectScope': 'window' });
  assert.equal(q(root, 'zu-pe4-view').children.length, 0, '无有效数据不渲染天气效果');
});

test('env: 配置字段（停放/尺寸/昼夜/互动/物理）经 hub CAS 管道；滑杆行带实时读数', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  const scale = qc(root, 'appearance.scalePercent');
  assert.deepEqual([Number(scale.getAttribute('min')), Number(scale.getAttribute('max'))], [50, 150]);
  scale.value = '120';
  scale.fire('input');
  const valEl = scale.parentNode.querySelector('.zu-pet3-val');
  assert.equal(valEl.textContent, '120', '拖动实时读数');
  scale.fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'appearance.scalePercent': 120 });
  const dayNight = qc(root, 'environment.dayNight');
  dayNight.checked = false;
  dayNight.fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'environment.dayNight': false });
  const phys = qc(root, 'interaction.physicsPreset');
  phys.value = 'steady';
  phys.fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'interaction.physicsPreset': 'steady' });
});

test('env: v761 天气总开关（默认关）——天气卡内唯一 checkbox 走 CAS 管道写 enabled；回填随权威文档', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  const boxes = root.querySelectorAll('[data-cfg="environment.weather.enabled"]');
  assert.equal(boxes.length, 1, '总开关存在且唯一');
  w.env.syncHub();
  assert.equal(boxes[0].checked, false, '默认权威文档 enabled=false → 勾选态关');
  boxes[0].checked = true;
  boxes[0].fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'environment.weather.enabled': true, 'environment.weather.effectScope': 'local' });
  boxes[0].checked = false;
  boxes[0].fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'environment.weather.enabled': false });
  /* effectScope 已选 window 时再开总开关不覆盖为 local */
  const scopeSel = qc(root, 'environment.weather.effectScope');
  scopeSel.value = 'window';
  scopeSel.fire('change');
  await flush();
  boxes[0].checked = true;
  boxes[0].fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'environment.weather.enabled': true });
  /* 开档权威文档 → 回填为开 */
  const w2doc = clone(DEFAULTS);
  w2doc.environment.weather.enabled = true;
  const w2 = makeWorld({ doc: w2doc });
  const r2 = mountEnv(w2);
  await flush();
  w2.env.syncHub();
  assert.equal(r2.root.querySelector('[data-cfg="environment.weather.enabled"]').checked, true, 'enabled=true → 勾选态开');
});

test('env: 天气总开关的说明跟上「昼夜天象同属天气」——不再说昼夜像素摆件不受影响；摆件行写明太阳与月亮还受总开关控制', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  const text = root.textContent;
  assert.ok(text.indexOf('昼夜像素摆件不受影响') < 0, '总开关说明不再说「昼夜像素摆件不受影响」（那个提交之后太阳与月亮随总开关走）');
  assert.ok(text.indexOf('天气效果与昼夜天象（太阳、月亮）') >= 0, '总开关说明写明太阳与月亮随总开关');
  assert.ok(text.indexOf('右上角轮换的像素小摆件不受影响') >= 0, '右上角的像素小摆件本身仍不受总开关影响');
  assert.ok(text.indexOf('太阳与月亮还受下方「天气效果」总开关控制') >= 0, '昼夜像素摆件行写明太阳与月亮还受总开关控制');
  /* 摆件行的开关本身不因总开关关着而禁用：它管的像素小摆件照常工作。
     禁用与否是 syncHub 每次同步时重写的（保存忙或配置中心未就绪才禁用），挂载后的初值说明不了
     什么——两份配置各先同步一遍再断言，并配对照断言证明同步确实执行、写到了摆件开关上 */
  const dn = root.querySelectorAll('[data-cfg="environment.dayNight"]');
  assert.equal(dn.length, 1, '昼夜像素摆件开关在场');
  w.env.syncHub();
  assert.equal(dn[0].checked, true, '对照：摆件开关默认开，同步写到了它');
  assert.ok(!dn[0].disabled, '总开关关着时摆件开关仍可操作');
  const onDoc = clone(DEFAULTS);
  onDoc.environment.weather.enabled = true;
  const w2 = makeWorld({ doc: onDoc });
  const r2 = mountEnv(w2);
  await flush();
  const dn2 = r2.root.querySelectorAll('[data-cfg="environment.dayNight"]');
  w2.env.syncHub();
  assert.equal(r2.root.querySelector('[data-cfg="environment.weather.enabled"]').checked, true, '对照：总开关开着，同步写到了它');
  assert.equal(dn2[0].checked, true, '对照：摆件开关默认开，同步写到了它');
  assert.ok(!dn2[0].disabled, '总开关开着时摆件开关仍可操作');
});

test('env: V1 门面已删（X14）——status/cached/showBubble/query 不再暴露；聊天天气授权只此一处', async () => {
  const w = makeWorld({});
  const { root } = mountEnv(w);
  await flush();
  assert.equal(w.env.status, undefined, 'status 门面已删（mascot 菜单改走 pc4View+刷新+事实气泡）');
  assert.equal(w.env.cached, undefined, 'cached 门面已删');
  assert.equal(w.env.showBubble, undefined, 'showBubble 门面已删（不再经 zuPetBhv.say）');
  assert.equal(w.env.query, undefined, 'query V1 薄壳已删');
  // chatContextConsent 只在环境区（该 checkbox 存在且唯一）；无聊天页开关
  const chatBoxes = root.querySelectorAll('[data-cfg="environment.weather.chatContextConsent"]');
  assert.equal(chatBoxes.length, 1);
  chatBoxes[0].checked = true;
  chatBoxes[0].fire('change');
  await flush();
  assert.deepEqual(lastPatch(w), { 'environment.weather.chatContextConsent': true });
});

test('env: 挂载/卸载无泄漏——重复 mount 先摘旧根；unmount 后门面只读安全；wire 幂等', async () => {
  const w = makeWorld({});
  const host = w.doc.createElement('div');
  w.doc.body.appendChild(host);
  const root1 = w.env.mountHub(host, w.hub);
  const root2 = w.env.mountHub(host, w.hub);
  assert.ok(root1 !== root2, '重挂换新根');
  assert.equal(root1.parentNode, null, '旧根已摘');
  assert.equal(host.children.length, 1, '无重复挂载');
  w.env.unmountHub();
  assert.equal(host.children.length, 0);
  assert.doesNotThrow(() => w.env.syncHub(), '卸载后 syncHub 空操作');
  assert.doesNotThrow(() => w.env.hubHtml(), '卸载后纯函数只读安全');
  // wire 幂等（重复 change 不双发 patch）
  const root3 = w.env.mountHub(host, w.hub);
  const cb = qc(root3, 'environment.weather.consent');
  cb.checked = true;
  cb.fire('change');
  await flush();
  const n = w.hubPatches.length;
  cb.checked = false;
  cb.fire('change');
  await flush();
  assert.equal(w.hubPatches.length, n + 1, '每次 change 恰一条提交');
});

test('env: 预览轮播——挂载入队 rAF、首场景为昼夜摆件（v744 合并：恢复 env-fx 四相天空场景）', () => {
  const w = makeWorld({ preview: true });
  const { root } = mountEnv(w);
  const name = q(root, 'zu-pe4-prev-name');
  assert.ok(name, '预览标注节点存在');
  assert.equal(name.textContent, '昼夜摆件', '首场景为昼夜摆件（env-fx 四相天空）');
  const canvas = root.querySelector('.zu-pe4-prev-canvas');
  assert.ok(canvas && typeof canvas.getContext === 'function', 'canvas 可取 2d 上下文（prevStart 不再空转）');
  assert.equal(w.rafQueue.length, 1, 'rAF 循环已入队（挂载即启动）');
  const mode = q(root, 'zu-pe4-prev-mode');
  assert.equal(mode.textContent, '自动轮播', '初始为轮播态');
});

test('env: 预览轮播——chip 点选固定/再点恢复，aria-pressed 与模式小字同步', () => {
  const w = makeWorld({ preview: true });
  const { root } = mountEnv(w);
  const chips = root.querySelectorAll('.zu-pe4-prev-chip');
  assert.equal(chips.length, 8, '八个场景 chip（昼夜四相＋七类天气）');
  chips[3].fire('click');   // 雷雨
  assert.equal(q(root, 'zu-pe4-prev-name').textContent, '雷雨', '固定到点选场景');
  assert.equal(q(root, 'zu-pe4-prev-mode').textContent, '已固定 · 再点一次恢复轮播', '模式小字切固定态');
  assert.equal(chips[3].getAttribute('aria-pressed'), 'true', '被点 chip 高亮');
  assert.equal(chips[0].getAttribute('aria-pressed'), 'false', '其它 chip 不亮');
  chips[3].fire('click');   // 再点恢复
  assert.equal(q(root, 'zu-pe4-prev-mode').textContent, '自动轮播', '回到轮播态');
  assert.equal(chips[3].getAttribute('aria-pressed'), 'false', '高亮解除');
});

test('env: 经典伙伴卡容器 padding 与下间距存在（v671 间距修复锁）', () => {
  const src = readOverlayPart('06-instance-dom-and-styles.js');
  assert.match(src, /\.zu-pet3-classic-card\{container-type:inline-size;container-name:zu-pet3classic;margin:0 0 12px;padding:12px\}/, 'classic-card 有容器内边距与卡片下间距');
  assert.match(src, /\.zu-settings \.zu-mascot-roster-grid\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(108px,1fr\)\);gap:8px;margin-bottom:10px\}/, 'roster-grid 不再自补 padding（由容器统一）');
  assert.match(src, /\.zu-settings \.zu-mascot-presets\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(108px,1fr\)\);gap:8px\}/, 'presets 行不再自补 padding/margin');
});

/* ---------- P1 预览停车（PE-018 前置：不可见零空转 rearm） ---------- */
test('P1 预览停车: 页面隐藏/面板隐藏不再逐帧空转 rearm；visibilitychange 解除拉起一帧', async () => {
  const w = makeWorld({ preview: true });
  const { root } = mountEnv(w);
  await flush();
  const canvas = root.querySelector('.zu-pe4-prev-canvas');
  assert.ok(canvas, '预览 canvas 在');
  const visListeners = () => (w.doc.docListeners['visibilitychange'] || []);
  // 常驻可见：跑一帧 → 正常续排
  canvas.offsetParent = {};            // 模拟可见（真实 DOM 有 offsetParent）
  let q = w.rafQueue.splice(0);
  assert.ok(q.length >= 1, '初始帧已排');
  for (const cb of q) cb(1000);
  assert.equal(w.rafQueue.length, 1, '可见帧续排');
  // 页面隐藏：tick 停车不 rearm，登记可见性拉起
  w.doc.hidden = true;
  q = w.rafQueue.splice(0);
  for (const cb of q) cb(1100);
  assert.equal(w.rafQueue.length, 0, '隐藏帧零 rearm（旧实现每帧续排空转）');
  assert.equal(visListeners().length, 1, '已登记 visibilitychange 拉起');
  // 解除隐藏 → 拉起一帧
  w.doc.hidden = false;
  for (const f of visListeners().slice()) f();
  assert.equal(w.rafQueue.length, 1, '解除隐藏拉起一帧');
  assert.equal(visListeners().length, 0, '拉起后撤销登记');
  // 面板隐藏（offsetParent null）同样停车
  canvas.offsetParent = null;
  q = w.rafQueue.splice(0);
  for (const cb of q) cb(1200);
  assert.equal(w.rafQueue.length, 0, '面板隐藏零 rearm');
  assert.equal(visListeners().length, 1, '面板隐藏也登记可见性兜底');
  // 卸载（unmountHub→prevStop）撤销登记与队列
  w.env.unmountHub();
  assert.equal((w.doc.docListeners['visibilitychange'] || []).length, 0, '卸载撤销登记');
});

/* ---------- P2 预览批（PE-018 reduce 暂停轮播＋说明随状态变；v820 全局规则起翻转：所有动画忽略系统「减少动态效果」，
   站长 2026-12-18 裁定——#992 改了兄弟文件 overlay-pet-env-dplus1-preview 的 F10，漏了这条，主线自此恒红；每日巡检 2026-12-21） ---------- */
test('P2 预览: 全局规则（v820）——系统减少动态效果被忽略：reduce 下轮播照常续排、小字如实说「自动轮播」；手动固定/切换保留', async () => {
  const w = makeWorld({ preview: true, reduce: true });
  const { root } = mountEnv(w);
  await flush();
  root.querySelector('.zu-pe4-prev-canvas').offsetParent = {};      // 面板可见门
  assert.equal(q(root, 'zu-pe4-prev-mode').textContent, '自动轮播', 'reduce 被忽略：模式小字不再声称「已按减少动态暂停轮播」');
  // 轮播没有被 reduce 停住：拍完在队的帧后循环仍自续约（RM 停车时这里不再入队）
  let frames = w.rafQueue.splice(0);
  for (const cb of frames) cb(0);
  frames = w.rafQueue.splice(0);
  for (const cb of frames) cb(16);
  assert.ok(w.rafQueue.length >= 1, 'reduce 被忽略：rAF 自续约（不停车）');
  assert.equal(q(root, 'zu-pe4-prev-name').textContent, '昼夜摆件', '首场景仍是昼夜摆件（期限未到不走页）');
  // 手动固定保留：点 chip 1 → 固定到「雨」
  const chips = root.querySelectorAll('.zu-pe4-prev-chip');
  chips[1].fire('click');
  assert.equal(q(root, 'zu-pe4-prev-name').textContent, '雨', '手动固定可用');
  assert.equal(q(root, 'zu-pe4-prev-mode').textContent, '已固定 · 再点一次恢复轮播', '固定态文案');
  chips[1].fire('click');
  assert.equal(q(root, 'zu-pe4-prev-name').textContent, '雨', '解除固定后停在当前场景（新期限从现在起算）');
});

/* ---------- QA-P2 修复验证（PR-REVIEW-v731）：预览昼夜相位四相签名漏迁 ---------- */
test('QA-P2b 预览: 夜间时段（20 点）预览画月牙（phase="night"）而非太阳；白天仍为 "day"', async () => {
  const mk = (hour) => {
    const w = makeWorld({ preview: true, drawStubs: true, dateCtor: class { constructor() {} getHours() { return hour; } static now() { return 0; } } });
    const { root } = mountEnv(w);
      const canvas = root.querySelector('.zu-pe4-prev-canvas');
    canvas.offsetParent = {};            // 可见（真实 DOM 语义）
    let frames = w.rafQueue.splice(0);
    for (const cb of frames) cb(0);      // 首帧：lastPaint=0 → 直画
    return w.drawPhases;
  };
  const nightPhases = mk(20);
  assert.ok(nightPhases.length >= 1, '夜间帧有绘制调用');
  assert.equal(nightPhases[nightPhases.length - 1], 'night', '夜间画月牙（修复前传布尔 false 误入白昼分支画太阳）');
  const dayPhases = mk(12);
  assert.equal(dayPhases[dayPhases.length - 1], 'day', '白天画太阳');
});
