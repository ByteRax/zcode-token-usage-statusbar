'use strict';
/* SnowFX 5.2 R4.2 · P2-01：真实像素测量的结果语义（SnowFX 浏览器像素用例共用的判定）。
 *
 * 历史缺陷（2026-12-28 审查复现）：theme-snowfx-52r4-material-parity 写的是
 *   if (!m || !m.results) { t.skip('页面没有返回测量结果'); return; }
 * 把求值器换成 async () => ({}) 之后两条本该失败的用例被记成 2 条跳过——空结果＝「没验证却被记成跳过」。
 * 现在判定只有这一份，三份像素用例（52r4-material-parity／52r3-material-output／52r4-canvas-depth）都调它：
 *   - 一条测量：每个字段必须是有限数（缺字段、NaN、Infinity、字符串、负样本数都是 FAIL），计数字段是非负整数，样本数有下限；
 *   - 一页结果：{ contexts: { webgl2, webgl, canvas2d }, results: { … } }。某后端缺失或报 skipped 时只认「页面明确报对应上下文
 *     为 false」这一种环境缺失；上下文可用却没结果、页面没报上下文事实、报了 skipped 而上下文事实为 true，一律 FAIL；
 *   - 调用方可以用 required 点名「必须量到」的后端（例如 Canvas2D 是宿主必备能力）：它们明确拿不到上下文也算 FAIL；缺省不点名——
 *     页面明确报告某上下文无法创建，是唯一允许的 SKIP 来源；
 *   - 覆盖四态：PASS（期望后端全部量到）／PARTIAL（可选后端明确缺失，其余量到——联合比较里涉及缺失后端的部分由调用方明确记为
 *     未覆盖）／SKIP（一个都没量到、且全是明确的环境缺失）／FAIL。不给任何缺失数据配默认值：value || 0 这种写法不存在。 */

const CONTEXT_OF = { gl2: 'webgl2', gl1: 'webgl', c2d: 'canvas2d', inline: 'canvas2d' };
const LABEL_OF = { gl2: 'WebGL2', gl1: 'WebGL1', c2d: 'Canvas2D 正式', inline: 'Canvas2D 内联' };
/* SnowFX 像素用例共用的测量字段（52r4-material-parity 的 measure() 口径）与其计数；其它用例按自己的字段集传 spec。 */
const PARITY_FIELDS = ['surfaceMean', 'topRange', 'upperRange', 'deepRange', 'topMean', 'innerMean', 'contactMean', 'interiorStd', 'lowFreqStd', 'blotch', 'streak',
  'b6Mean', 'b16Mean', 'litMean', 'leeMean', 'leftMean', 'rightMean', 'cool'];
const PARITY_COUNTS = ['samples', 'litN', 'leeN'];
const MIN_SAMPLES = 1000;

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const show = (value) => { try { return JSON.stringify(value, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v).slice(0, 400); } catch (e) { return String(value); } };

/* 一条测量：字段全是有限数、计数是非负整数、样本数 ≥ 下限。返回问题清单（空＝有效）。 */
function validateMeasurement(entry, spec = {}) {
  const problems = [];
  const fields = spec.fields || PARITY_FIELDS, counts = spec.counts || PARITY_COUNTS, minSamples = spec.minSamples === undefined ? MIN_SAMPLES : spec.minSamples;
  if (!isObject(entry)) return ['测量不是对象：' + show(entry)];
  if (entry.skipped !== undefined) problems.push('带 skipped：' + show(entry.skipped));
  if (entry.error !== undefined) problems.push('带 error：' + show(entry.error));
  for (const field of fields) {
    if (!(field in entry)) { problems.push('缺字段 ' + field); continue; }
    const value = entry[field];
    if (typeof value !== 'number') { problems.push(field + ' 不是数值（' + typeof value + '）：' + show(value)); continue; }
    if (!Number.isFinite(value)) problems.push(field + (Number.isNaN(value) ? ' 是 NaN' : ' 是 ' + value));
  }
  for (const count of counts) {
    if (!(count in entry)) { problems.push('缺计数 ' + count); continue; }
    const value = entry[count];
    if (!Number.isInteger(value) || value < 0) problems.push(count + ' 不是非负整数：' + show(value));
  }
  if ('samples' in entry && Number.isInteger(entry.samples) && entry.samples >= 0 && entry.samples < minSamples) problems.push('样本不足：samples＝' + entry.samples + '（< ' + minSamples + '）');
  return problems;
}

function contextFact(out, context, failures, label) {
  const fact = out.contexts === undefined ? undefined : out.contexts[context];
  if (typeof fact !== 'boolean') { failures.push(label + '：没有报 out.contexts.' + context + '，没有上下文事实可对账（分不清「没上下文」与「失败被吞成跳过」）'); return null; }
  return fact;
}

/* 一页结果的四态判定。expected：
 *   backends  必填。{ 后端键: 上下文名 | null }，null＝不依赖可选上下文（宿主必备能力）
 *   themes    两级形态（results[主题][后端]）时给主题键数组；缺省＝一级形态（results[键] 直接是测量，键任意）
 *   required  必须量到的后端键（明确拿不到上下文也算 FAIL）；缺省不点名
 *   fields／counts／minSamples  测量字段集（缺省＝parity 口径）
 *   everyEntry＋context  扁平表形态：results 的每一项都是测量（键任意），全部有效且表非空；context 是它们共同依赖的上下文名
 */
function classifyPixelValidation(out, expected) {
  const failures = [], measured = [], envMissing = [], notes = [];
  const verdict = { status: 'fail', reason: null, failures, measured, envMissing, notes };
  let backends = expected && expected.backends;
  /* everyEntry 形态：results 是一张扁平表（键任意，如「深色:wave」「浅色:flatThick」），每一项都必须是有效测量，且表不能为空 */
  const everyEntry = !!(expected && expected.everyEntry);
  if (everyEntry) {
    if (!isObject(out)) { failures.push('页面没有返回测量结果（' + (out === null ? 'null' : out === undefined ? 'undefined' : Array.isArray(out) ? '数组' : typeof out) + '）'); verdict.reason = failures[0]; return verdict; }
    if (!isObject(out.results)) { failures.push('out.results ' + (out.results === undefined ? '缺失' : Array.isArray(out.results) ? '是数组' : '不是对象') + '：' + show(out.results)); verdict.reason = failures[0]; return verdict; }
    const context = expected.context || 'canvas2d', fact = contextFact(out, context, failures, '页面');
    if (failures.length) { verdict.reason = failures[0]; return verdict; }
    if (!Object.keys(out.results).length) {
      if (fact === false) { verdict.status = 'skip'; verdict.reason = '页面明确报 ' + context + ' 上下文无法创建，没有返回任何测量'; return verdict; }
      failures.push('页面声明 ' + context + ' 上下文可用，却没有返回任何测量'); verdict.reason = failures[0]; return verdict;
    }
    backends = {};
    for (const key of Object.keys(out.results)) backends[key] = fact ? null : context;
  }
  if (!isObject(backends) || !Object.keys(backends).length) { failures.push('判定缺期望后端'); verdict.reason = failures[0]; return verdict; }
  const themes = expected.themes === undefined ? null : expected.themes;
  const required = expected.required || [];
  if (!isObject(out)) { failures.push('页面没有返回测量结果（' + (out === null ? 'null' : out === undefined ? 'undefined' : Array.isArray(out) ? '数组' : typeof out) + '）'); verdict.reason = failures[0]; return verdict; }
  if (!isObject(out.results)) { failures.push('out.results ' + (out.results === undefined ? '缺失' : Array.isArray(out.results) ? '是数组' : '不是对象') + '：' + show(out.results)); verdict.reason = failures[0]; return verdict; }
  if (themes) for (const theme of themes) if (!isObject(out.results[theme])) failures.push('缺失期望主题 ' + theme + '：' + show(out.results[theme]));
  if (failures.length) { verdict.reason = failures[0]; return verdict; }
  /* 上下文事实先对账：页面必须把每个相关上下文报成布尔 */
  const facts = {};
  for (const [key, context] of Object.entries(backends)) {
    if (context === null) continue;
    if (!(context in facts)) facts[context] = contextFact(out, context, failures, LABEL_OF[key] || key);
  }
  if (failures.length) { verdict.reason = failures[0]; return verdict; }
  const rows = themes ? themes.map((theme) => [theme, out.results[theme]]) : [['*', out.results]];
  for (const [row, entries] of rows) {
    for (const [key, context] of Object.entries(backends)) {
      const label = (themes ? (row === 'dark' ? '深色' : row === 'light' ? '浅色' : row) + '：' : '') + (LABEL_OF[key] || key);
      const entry = entries[key];
      const missing = context !== null && facts[context] === false;
      if (entry === undefined || entry === null) {
        if (missing) { envMissing.push(label); continue; }
        failures.push(label + ' 没有返回测量结果（' + (entry === null ? 'null' : '缺失') + '），而上下文事实为可用'); continue;
      }
      if (isObject(entry) && entry.skipped !== undefined && !('samples' in entry)) {
        const reason = typeof entry.skipped === 'string' && entry.skipped ? entry.skipped : null;
        if (reason === null) { failures.push(label + ' 的 skipped 不是非空字符串：' + show(entry.skipped)); continue; }
        if (missing) { envMissing.push(label + '（' + reason + '）'); continue; }
        failures.push(label + ' 报了 skipped（' + reason + '），但上下文事实为可用'); continue;
      }
      if (missing) notes.push(label + '：上下文报为 false 却返回了测量，按测量判定');
      const problems = validateMeasurement(entry, expected);
      if (problems.length) { failures.push(label + ' 的测量无效：' + problems.join('；') + '：' + show(entry)); continue; }
      measured.push(label);
    }
  }
  for (const key of required) {
    const context = backends[key];
    {
      const label = LABEL_OF[key] || key;
      const gone = envMissing.some((item) => item.indexOf(label) === 0 || item.indexOf('：' + label) >= 0);
      if (gone) failures.push(label + ' 是必须量到的后端，拿不到上下文不算环境缺失：' + envMissing.filter((item) => item.indexOf(label) >= 0).join('／'));
    }
  }
  if (failures.length) { verdict.status = 'fail'; verdict.reason = failures[0]; return verdict; }
  if (!measured.length) { verdict.status = 'skip'; verdict.reason = '期望的测量全部是明确的环境缺失：' + envMissing.join('、'); return verdict; }
  verdict.status = envMissing.length ? 'partial' : 'pass';
  verdict.reason = envMissing.length ? '部分覆盖——' + envMissing.join('、') + ' 没有覆盖；量到：' + measured.join('、') : null;
  return verdict;
}

/* 断言形态：FAIL 抛断言错误（问题清单全文）；一个都没量到才 t.skip；部分覆盖把未覆盖项写进诊断。返回判定供调用方按 measured／envMissing 分路。 */
function assertPixelMeasurement(t, out, expected, info) {
  const verdict = classifyPixelValidation(out, expected);
  const head = (info && info.label ? info.label + '：' : '') + (info && info.browser ? '［' + info.browser + '］' : '');
  if (verdict.status === 'fail') {
    const error = new AssertionError(head + '像素测量判定 FAIL：' + verdict.failures.join('｜'));
    error.verdict = verdict;
    throw error;
  }
  if (verdict.status === 'skip') { if (t && typeof t.skip === 'function') t.skip(head + verdict.reason); return verdict; }
  if (verdict.status === 'partial' && t && typeof t.diagnostic === 'function') t.diagnostic(head + 'PARTIAL COVERAGE：' + verdict.reason);
  return verdict;
}

class AssertionError extends Error {
  constructor(message) { super(message); this.name = 'AssertionError'; this.code = 'ERR_ASSERTION'; }
}

module.exports = { PARITY_FIELDS, PARITY_COUNTS, CONTEXT_OF, LABEL_OF, MIN_SAMPLES, validateMeasurement, classifyPixelValidation, assertPixelMeasurement };
