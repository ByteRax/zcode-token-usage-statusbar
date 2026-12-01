/* src/overlay/00-ui-c-formatters.js —— 跨端格式化公共纯函数层（specs/ui-design-system.md §6，Phase 2 W1a）。
 * 职责：数字缩写、金额、转义、完整时间戳、百分比的同源纯函数。桌面分片以薄 wrapper 委托到这里
 * （07 分片 cnUnit/fmtMoney/fmtStartS、01 分片 unit2/fxTip money），扩展两页与 WorkBuddy 保留各自实现、
 * 由契约测试锁同源（tests/overlay-formatters-golden.test.cjs、tests/extension-ui-tokens.test.cjs、
 * tests/wb-ui-tokens.test.cjs）。
 * 加载位置：文件名字典序在 00-boot-state-i18n.js 与 00-ui-a-tokens-and-icons.js 之后、
 * 01-git-and-doc-tooltips.js 之前，位于外层 IIFE 内部。
 * 约束：顶层零副作用（只有 var 与 function 声明），不读 state / document / window / 闭包设置，
 * 全部开关显式入参；跨模块访问只发生在函数体内。切片纪律：把 07 分片开头格式函数段或 01 分片
 * unit2/money 段整段切进 vm 求值的测试，须把本分片预拼进沙箱（同 overlay-resmon-registry.test.cjs
 * 预拼 00-ui-a 的做法）。
 * 逐字节复刻既有算法，不做顺手改进：null/NaN/Infinity 的呈现、TypeError 面、<¥0.01 门、
 * rawUsdDollars 的 $ 无 toFixed 全部保持现状。语义来源＝审计 A06（run uigoal-20261130-a7f3）
 * 的差异条目：1（cn 下位 String 原样）、2（forceKmb 先取整再除）、3（扩展 en 无 B 档）、
 * 4（中文单位尾零两形态）、6（金额空值三方言）、7（fxTip $ 口径无 toFixed）、9（无效时间戳
 * 空值呈现留给各端 wrapper）、11（转义三方言实体集）。
 * 时长族不合并（差异 8：8 种方言无可合并对）；fmt/countFmt/sec/fmtTime/zuSpNum 等其余函数不动。 */
function zuNumTrim2(x) {
  /* 至多两位小数并去尾零（原 cnUnit/unit2：58.25万、142万、1亿）。TypeError 面原样：非 number 入参照旧抛。 */
  return x.toFixed(2).replace(/\.?0+$/, "");
}
function zuNumScale(n, mode) {
  /* 严格复刻桌面 fmt 的三条缩写算法（不含 fmt 的 n=n||0 归一与 mobileMode 守卫——那两层留在 fmt）：
   * "cn"：≥1e8/≥1e4 走 zuNumTrim2 拼「亿/万」，下位 String(n) 原样（差异 1）；
   * "kmbRounded"：先四舍五入再除（差异 2，防缩放后浮点半数偏差），B/M 2dp、K 1dp；
   * 其余（"kmb"）：直除 toFixed，B/M 2dp、K 1dp、下位 String(n)。未知 mode 落 "kmb"。 */
  if (mode === "kmbRounded") {
    if (n >= 1e9) return (Math.round(n / 1e7) / 100).toFixed(2) + "B";
    if (n >= 1e6) return (Math.round(n / 1e4) / 100).toFixed(2) + "M";
    if (n >= 1e3) return (Math.round(n / 100) / 10).toFixed(1) + "K";
    return String(n);
  }
  if (mode === "cn") {
    if (n >= 1e8) return zuNumTrim2(n / 1e8) + "亿";
    if (n >= 1e4) return zuNumTrim2(n / 1e4) + "万";
    return String(n);
  }
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(n);
}
function zuNumScaleRounded(n, zh) {
  /* 扩展两页 fmtCompact 算法（wb 同款 zh 分支）：下位 Math.round、中文固定 2 位不去尾零（差异 4）、
   * en 无 B 档（差异 3，1e12 → "1000000.00M"）。wb 的 en ≥1e9 有 B 档，与扩展页此一处不同，
   * 由 wb 自身实现保留、契约测试锁定，本函数不复刻 B 档。 */
  if (zh) {
    if (n >= 1e8) return (n / 1e8).toFixed(2) + "亿";
    if (n >= 1e4) return (n / 1e4).toFixed(2) + "万";
    return String(Math.round(n));
  }
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(Math.round(n));
}
function zuMoney(usd, rate, o) {
  /* 金额四方言参数化。guard："none"＝桌面 fmtMoney / fxTip money 的无守卫面（null/字符串直接进
   * 算式，TypeError 原样，差异 6）；"dash"＝wb money 守卫（usd==null 或 !isFinite → "—"，
   * 不做 typeof 检查——字符串 "12.3" 照旧穿透、$ 分支 TypeError 原样）；"hyphen"＝扩展 fmtCost
   * 口径（非 number 或 !isFinite → "-"，且无 <¥0.01/<$0.01 门——扩展页审计样本 0.001 → "¥0.01"/
   * "$0.00"）。dp：2（桌面/wb/insights）或 4（context）。
   * rawUsdDollars=true＝fxTip 牌价卡口径（差异 7）：不设 <¥0.01/<$0.01 门、$ 分支取 4 位舍入原值
   * 无 toFixed（"$0.001"、"$1"、"$123.456"）。门只在 guard!=="hyphen" 且非 raw 时生效。 */
  var dp = o && o.dp === 4 ? 4 : 2;
  var raw = !!(o && o.rawUsdDollars);
  var guard = o && o.guard;
  if (guard === "dash" && (usd == null || !isFinite(usd))) return "—";
  if (guard === "hyphen" && (typeof usd !== "number" || !isFinite(usd))) return "-";
  if (raw) {
    return rate > 0 ? "¥" + (usd * rate).toFixed(dp) : "$" + (Math.round(usd * 10000) / 10000);
  }
  if (rate > 0) {
    var v = usd * rate;
    if (guard !== "hyphen" && v > 0 && v < 0.01) return "<¥0.01";
    return "¥" + v.toFixed(dp);
  }
  if (guard !== "hyphen" && usd > 0 && usd < 0.01) return "<$0.01";
  return "$" + usd.toFixed(dp);
}
function zuEsc(s, o) {
  /* 转义实体集参数化（差异 11）：基准替换 & 和 <；o.gt 追加 >（桌面 ttEsc、扩展页 esc），
   * o.quote 追加 "（扩展页 esc）。wb esc（只有 & <）＝ o 省略。入参归一化（ttEsc 的 String(s)、
   * 扩展的 s||""、wb 的 v==null?"":v）留在各端，本函数只做 String(s) 后的实体替换。 */
  var out = String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  if (o && o.gt) out = out.replace(/>/g, "&gt;");
  if (o && o.quote) out = out.replace(/"/g, "&quot;");
  return out;
}
function zuStampValid(ms) {
  /* "YYYY-MM-DD HH:MM:SS" 有效域单一实现（fmtStartS / wb stampOf / 扩展 fmtDateTime 共享形态）。
   * Invalid Date（NaN/Infinity/"abc" 等解析不出）返回 null；0/null 等空值不是「无效」——
   * epoch 起点照常格式化，空值呈现（"?" / "—" / NaN 串 / 1970 归零）由各端 wrapper 决定（差异 9）。 */
  var d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  function two(v) { return (v < 10 ? "0" : "") + v; }
  return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) +
    " " + two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds());
}
function zuPctOf(a, b) {
  /* insights/context 两页 pctOf 同码（重复项 3.2-2）：b>0 才算，负/零 b → "—"。 */
  return b > 0 ? (a / b * 100).toFixed(1) + "%" : "—";
}
