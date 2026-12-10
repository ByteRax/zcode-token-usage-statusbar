'use strict';
/* v661 行情芯片浮层自绘：接线契约锁 ——
 * 宿主插槽 tooltip（Radix）遇任意 scroll 事件即全局关闭，流式输出期间聊天时间线 ~120ms
 * 连续自动滚动，悬停气泡秒死（2026-12-07 真机 CDP 探针定案，详见 specs/market-architecture.md
 * §4.5.1）。芯片通道改为：扩展把 buildChipText 产物随 market-status.json 的 chip 字段落盘 →
 * marketSettings 帧整包携带 → 浮层在工具行 trailing 容器挂 .zu-mkt-chip + 自管生命周期
 * 悬停详情卡。本文件锁住四层接线的源码契约；行为验收走真机 CDP（用户拍板第一优选通道）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlaySource();
const S01 = readOverlayPart('01-git-and-doc-tooltips.js');
const S11 = readOverlayPart('11-instance-toolbar-chips.js');
const S06 = readOverlayPart('06-instance-dom-and-styles.js');
const S08 = readOverlayPart('08-instance-bridge-and-subrate.js');
const S12 = readOverlayPart('12-instance-mount-and-boot.js');
const extMain = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'zcode-token-usage-statusbar', 'extension-main.cjs'), 'utf8');
const extMarket = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'zcode-token-usage-statusbar', 'extension-market.cjs'), 'utf8');
const injectMain = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'zcode-token-usage-statusbar', 'inject-main.cjs'), 'utf8');

test('[MKT-CHIP-1] 扩展侧：载荷随状态文件下发，插槽零写入，清单声明保留作回退位', () => {
  assert.match(extMarket, /chip: chipBrief\(\)/, 'buildStatusFile 携带 chip 字段');
  assert.match(extMarket, /function chipBrief\(\)/, 'chipBrief 载荷组装');
  assert.match(extMarket, /lastChipBuilt && lastChipBuilt\.text === built\.text && lastChipBuilt\.tooltip === built\.tooltip\) return/, '同内容零写放大');
  assert.doesNotMatch(extMarket, /chip_slot_update_failed/, '旧插槽写路径已撤（诊断键不复存在）');
  assert.doesNotMatch(extMarket, /ctx\.slots\.update\(CHIP_ITEM_ID/, '不再写 composer.status 插槽');
  // 清单声明保留：manifest 自检仍认 market-chip（向后兼容与未来回退位）
  assert.match(extMarket, /x\.id === CHIP_ITEM_ID/, '清单自检仍引用 CHIP_ITEM_ID');
  // 停用清理链不变：状态文件删除即带走 chip 载荷。
  // V4 契约 B 状态文件名是 market-v4-status.json（specs/market-v4-bridge-contract.md §8）；
  // 挂载重写（extension-market.cjs V4）落地前容忍旧名，落地后此断言随该文件自然钉在 V4 名上。
  assert.match(extMarket, /market-v4-status\.json|market-status\.json/, '状态文件名（V4 命名空间）');
});

test('[MKT-CHIP-2] 主桥与扩展宿主：open-ext-view 白名单放行 market', () => {
  // open-ext-view 的实现随行情桥进了 market-settings 域（v669 同段）：白名单断言读域文件
  const marketDomain = fs.readFileSync(path.join(__dirname, '..', 'domain-market-settings.cjs'), 'utf8');
  assert.match(marketDomain, /req\.viewId === "market" \? "market"/, 'market-settings 域 open-ext-view 白名单含 market');
  assert.match(extMain, /req\.viewId === "market" \? "market"/, 'extension-main processOpenRequestFile 白名单含 market');
  assert.match(extMain, /ctx\.views\.open\("market", "app"\)/, '扩展宿主打开 market 视图');
});

test('[MKT-CHIP-3] 浮层芯片：挂载/兜回/摘除与点击通道', () => {
  assert.match(S11, /function syncMarketChip\(\)/, 'syncMarketChip 存在');
  assert.match(S11, /function restoreMarketChip\(\)/, 'restoreMarketChip 存在');
  assert.match(S11, /if \(!chip \|\| !host\) \{ restoreMarketChip\(\); return; \}/, '摘除路径：无载荷/无锚点 → restoreMarketChip');
  assert.match(S11, /if \(inactive\(\)\) \{ restoreMarketChip\(\); return; \}/, '摘除路径：实例停用 → restoreMarketChip');
  assert.match(S11, /state\.marketSettings && state\.marketSettings\.status/, '载荷读 marketSettings.status.chip 链');
  assert.match(S11, /st\.chip && typeof st\.chip === "object"/, 'chip 形状门');
  assert.match(S11, /'\[data-testid="chat-model-select-trigger"\]'/, '锚点=模型选择触发按钮（trailing 容器）');
  assert.match(S11, /host\.insertBefore\(mktChipEl, anchor\)/, '位置兜回：模型选择按钮之前');
  // v671 方向三角：涨跌幅前 ▲/▼ 取代正负号（曾按用户先用需求做着色，真机验收后应用户要求移除——方向只靠三角不靠颜色）
  assert.match(S11, /querySelector\("\.zu-mkt-chip-t"\)/, '文本容器仍经 querySelector 直写');
  assert.match(S11, /var pm = chip\.text\.match\(\/\[\+\\-\]/, '涨跌幅段=首个带符号百分比（formatPct 产物形状）');
  assert.match(S11, /var pctPrefix = pm\[0\]\.charAt\(0\) === "-" \? "▼" : pm\[0\]\.charAt\(0\) === "\+" \? "▲" : "";/, '三角随符号：跌=实心下三角、涨=实心上三角、0.00% 无三角');
  assert.match(S11, /pctPrefix \? pctPrefix \+ pm\[0\]\.slice\(1\) : pm\[0\]/, '三角取代正负号');
  assert.doesNotMatch(S11, /zu-mkt-up|zu-mkt-down|data-zu-mkt-cm/, '着色整批移除（方向只靠三角不靠颜色）');
  assert.match(S11, /tEl\.textContent = chip\.text;/, '无百分比段（compact/错误形态）整段纯文本直写');
  assert.match(S11, /requestHostAction\("nativeContext", "open-ext-view", \{ viewId: "market" \}\)/, '点击=open-ext-view market（open-market 命令同效）');
  assert.match(S11, /zuChipHoverArm\(elT, function \(\) \{ showMktTip\(elT\); \}\)/, '悬停门槛：路过不弹');
  // 三个既有对账点全部接线（数据点 ×2 + DOM 对账 ×1）
  assert.equal(S08.split('syncMarketChip()').length - 1, 2, '08 分片两个数据点 reapply 接线');
  assert.match(S12, /syncMarketChip\(\)/, '12 分片 DOM 对账点接线');
});

test('[MKT-CHIP-4] 浮层详情卡：自管生命周期，滚动不收', () => {
  assert.match(S01, /var mktTip = document\.createElement\("div"\)/, '体级共享卡元素');
  assert.match(S01, /zusage-mkt-tip/, '卡类名（复用 zusage-quota-tip 清理链之外的独立标记）');
  assert.match(S01, /function showMktTip\(el\)/, 'showMktTip');
  assert.match(S01, /function hideMktTip\(\)/, 'hideMktTip');
  assert.match(S01, /MKT_HIDE_DELAY_MS = 220/, '延迟收起 220ms（指针移入卡内保活窗口）');
  assert.match(S01, /line\.textContent !== chip\.tooltip\) line\.textContent = chip\.tooltip/, 'tooltip 纯文本直写');
  assert.match(S01, /mktTip\.addEventListener\("mouseenter", cancelMktHide\)/, '卡内悬停保活');
  // 修复本质：卡的生命周期不挂任何 scroll 监听（宿主 Radix 的滚动即收行为不进浮层链）
  assert.doesNotMatch(S01, /mktTip[\s\S]{0,400}?addEventListener\("scroll"/, 'mktTip 不挂 scroll 监听');
  assert.doesNotMatch(S01, /addEventListener\("scroll", cancelMktHide\)/, '滚动不收卡');
});

test('[MKT-CHIP-5] 视格与版本：06 分片芯片样式、VERSION 台账随批顺延', () => {
  assert.match(S06, /\.zu-mkt-chip\{display:inline-flex/, '芯片视格样式在 06 分片');
  assert.match(S06, /\.zu-mkt-chip \.zu-mkt-chip-t\{max-width:256px/, '文本 256px 截断（对齐宿主 max-w-40）');
  assert.match(S06, /\[data-zusage-light\] \.zu-mkt-chip/, '浅色标记规则');
  assert.doesNotMatch(S06, /\.zu-mkt-chip \.zu-mkt-up|\.zu-mkt-chip \.zu-mkt-down|data-zu-mkt-cm/, '着色 CSS 整批移除（方向只靠三角）');
  assert.match(S06, /var VERSION = "v711";/, 'VERSION 随批次顺延（v669 行情默认源开启＋金十自备 Token 门，v670 渲染性能体检入账＋#768 修复批，v671 宠物环境预览轮播与七类观感重做，v672 速度格子代理面取 t/s 档位色，v673 watcher 安全与焦点回归批，v674 行情芯片方向三角＋资产短名单字，v675/v676 模型排行两批，v684 并行子代理个数角标，v686 鸣谢与支持批，v696 速度格并行数角标削顶修复，v697 联系与支持弹窗短视口内滚，限额恢复自动续跑 4.2 适配＋早发豁免空闲门 v700，v701 资源与性能中心 v0.4.6 同步收尾，v702 鸣谢弹窗方案 A+ 紧凑改版，v702 名单新鲜度 TTL 24h→5min，v704 增强模型候选列表跟随滚动，v705 宠物 dock 重映射瞬移修复，v706 诊断列表浏览冻结与吸顶控制头，v707 叠塔上限 5→100＋自由停放全权参与叠塔，v709 统计卡 Inspector 七批线归位，v710 资源中心 Tooltip 按下保活，v711 Usage Inspector 3.1：统计卡缓存命中率升格扩展区第 1 瓦片＋四档语义色、活动摘要＋右侧完整时间、范围说明弹层、密度解耦、分析区收敛）');
  assert.match(SRC, /行情芯片改浮层自绘/, '台账行在案');
  assert.match(SRC, /行情芯片方向三角/, 'v674 台账行在案');
});

/* [MKT-CHIP-6] V4 载荷形状门（契约 B：chip.{text,tooltip,mode,enabled,at,takeover}）：
 * enabled:false → 不显示（载荷 null → restore 摘除路径）；enabled 缺席（热文件先于冷文件部署）视为启用；
 * takeover:true（预警临时接管文案）照显——载荷原样透传，文案与三角规则不变。行为锁打在 mktChipPayload 上
 * （syncMarketChip 的渲染面由 MKT-CHIP-3 的源码契约 + 真机 CDP 验收覆盖）。 */
test('[MKT-CHIP-6] V4 载荷形状门：enabled:false 不显示、enabled 缺席照常、takeover 照显', () => {
  const start = S11.indexOf('var ZU_MKT_ANCHOR_FALLBACK');
  const end = S11.indexOf('function syncMarketChip()');
  assert.ok(start >= 0 && end > start, '芯片载荷段锚点成立');
  const payloadSrc = S11.slice(start, end);
  const run = (status) => {
    const ctx = { state: { marketSettings: { status } }, zuIcon: () => '<svg></svg>' };
    vm.runInNewContext(payloadSrc + '\n__out = mktChipPayload();', ctx, { filename: '11-mkt-chip-payload.js' });
    return ctx.__out;
  };
  // enabled:false → null（syncMarketChip 走 restoreMarketChip 摘除）
  assert.equal(run({ chip: { text: '黄金 1.00', tooltip: 't', enabled: false, takeover: false } }), null, 'enabled:false → 不显示');
  // enabled 缺席（旧状态文件/热冷文件时序）：判空不误杀，视为启用
  const legacy = run({ chip: { text: '黄金 1.00', tooltip: 't', mode: 'detail', at: 1 } });
  assert.ok(legacy && legacy.text === '黄金 1.00', 'enabled 缺席 → 照常显示');
  // takeover:true（预警临时接管）：文案照显，载荷原样透传（颜色与三角规则不变，浮层不额外改写）
  const takeover = run({ chip: { text: '⚠ XAUUSD 突破 3800', tooltip: '预警临时接管', enabled: true, takeover: true } });
  assert.ok(takeover && takeover.text === '⚠ XAUUSD 突破 3800' && takeover.takeover === true, 'takeover 文案照显');
  // enabled:true 照常
  assert.ok(run({ chip: { text: '黄金 1.00', tooltip: 't', enabled: true } }).text === '黄金 1.00', 'enabled:true → 显示');
  // 无文本（含 chip 缺席）→ 不显示（既有形状门）
  assert.equal(run({ chip: { text: '', enabled: true } }), null, '空文本 → 不显示');
  assert.equal(run({}), null, 'chip 缺席 → 不显示');
});
