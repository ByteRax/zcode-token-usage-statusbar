/* src/overlay/00-ui-a-tokens-and-icons.js —— 设计 Token 注册表（ZU_TOKENS）、插件自有根节点清单（ZU_UI_ROOTS）、
 * Token 样式表生成（zuUiDecl、zuUiTokensCss、zuUiEnsureStyle、zuUiRemoveStyle）、公共线性图标注册表（ZU_ICONS）
 * 与工厂（zuIcon、zuIconBody）、层级 Token 取值（zuZ）。契约见 specs/ui-design-system.md（Phase 1）。
 * 加载位置：文件名字典序排在 00-boot-state-i18n.js 之后、01-git-and-doc-tooltips.js 之前，位于外层 IIFE 内部。
 * 顶层零副作用：本分片顶层只有 var 与 function 声明，不读 document 与 window、不起任何定时器、不注册监听；
 * Token 样式表的注入由既有启动链显式调用 zuUiEnsureStyle 完成（12 分片 spawnInstance 末尾，每实例调用一次、函数幂等），
 * 旧代清理由 00 分片启动自清语句按 .zu-ui-style 类移除。ZU_UI_ROOTS 与 06 分片的
 * no-drag 联合规则、00 分片的启动自清选择器三处同步维护。
 * 图标为 24×24 viewBox 线性片段：currentColor、线宽 1.7；缺失名回退 dot；不注入任意 SVG。 */
var ZU_TOKENS = {
  /* 颜色族：键 = 去掉 --zu-ui- 前缀后的后缀；host = 宿主变量名或 null；fallback = 宿主深色主题权威值
   * （host-asar-theme-vars.json 的 theme-zai-dark；宿主值为嵌套 var 引用的项取解析值，见 specs/ui-design-system.md §2.2），
   * 只作跨端适配与文档的参考值——桌面 Token 样式表**不**把它写进声明（见 zuUiDecl）。
   * 宿主只有 usage-chart-1..6（asar 与 monorepo styles.css 双源核实，7..11 不存在），故注册到 chart-6 为止。 */
  color: {
    "c-bg": { host: "--color-background", fallback: "#161616" },
    "c-surface": { host: "--color-card", fallback: "#2b2b2b" },
    "c-surface-alt": { host: "--color-popover", fallback: "#2b2b2b" },
    "c-surface-hover": { host: "--color-hover", fallback: "#ffffff0d" },
    "c-surface-active": { host: "--color-menu-hover", fallback: "#363636" },
    "c-text": { host: "--color-foreground", fallback: "#f5f5f5" },
    "c-text-subtle": { host: "--color-foreground-subtle", fallback: "#d4d4d499" },
    "c-text-faint": { host: "--color-foreground-subtlest", fallback: "#d4d4d44d" },
    "c-text-inverse": { host: "--color-foreground-inverse", fallback: "#000" },
    "c-border": { host: "--color-border", fallback: "#ffffff1a" },
    "c-border-hover": { host: "--color-border-hover", fallback: "#ffffff26" },
    "c-input": { host: "--color-input", fallback: "#2b2b2b" },
    "c-input-border": { host: "--color-input-border", fallback: "#ffffff1a" },
    "c-focus": { host: "--color-input-border-focused", fallback: "#ffffff26" },
    "c-primary": { host: "--color-primary", fallback: "#fff" },
    "c-on-primary": { host: "--color-primary-foreground", fallback: "#000" },
    "c-success": { host: "--color-success", fallback: "#46bf72" },
    "c-warning": { host: "--color-warning", fallback: "#ff8a30" },
    "c-danger": { host: "--color-destructive", fallback: "#ff5c5c" },
    "c-accent": { host: "--color-brand", fallback: "#fff" },
    "c-tooltip-bg": { host: "--color-tooltip", fallback: "#2b2b2b" },
    "c-tooltip-text": { host: "--color-tooltip-foreground", fallback: "#f8f8f8" },
    "c-tooltip-tag-text": { host: "--color-tooltip-tag-foreground", fallback: "#adadad" },
    "c-chart-1": { host: "--color-usage-chart-1", fallback: "#4099ff" },
    "c-chart-2": { host: "--color-usage-chart-2", fallback: "#46bf72" },
    "c-chart-3": { host: "--color-usage-chart-3", fallback: "#7b5ce5" },
    "c-chart-4": { host: "--color-usage-chart-4", fallback: "#ff5c5c" },
    "c-chart-5": { host: "--color-usage-chart-5", fallback: "#ff8a30" },
    "c-chart-6": { host: "--color-usage-chart-6", fallback: "#42c8c8" }
  },
  /* PC4 环境场景装饰色（05-pet-env-fx 画布调色板）：纯常量表，不是宿主变量映射（color 族不变量：
   * host 必须是 --color-* 且唯一——本族刻意不进 zuUiDecl 的 fams，不产 CSS 声明）；画布不经 CSS
   * var 消费，05-pet-env-fx 直接读 ZU_TOKENS.scene[...]。场景色值只允许登记在本注册表，
   * 分片内零散落色（UI 一致性棘轮）。 */
  scene: {
    "env-sun": "#f6b73c",
    "env-sun-dawn": "#f6d5aa",
    "env-sun-dusk": "#f4b17d",
    "env-moon": "#c8ccd4",
    "env-moon-crater": "rgba(0,0,0,0.35)",
    "env-star": "#e7e9e4",
    "env-rain": "#7aa7d9",
    "env-cloud": "#8699ad",
    "env-cloud-storm": "#455670",
    "env-splash": "#c0e6f5",
    "env-ripple": "#a8d6e6",
    "env-bolt": "#e8c34a",
    "env-bolt-core": "#d5e8ff",
    "env-bolt-branch": "#b4d4f6",
    "env-snow": "#dfe7ef",
    "env-snow-crystal": "#e9f5f9",
    "env-snow-ground": "#e6eff6",
    "env-frost": "#bcd8e8",
    "env-frost-line": "#d2ebf7",
    "env-frost-edge": "#e6f3ff",
    "env-fog": "#aeb6bf",
    "env-fog-band": "#cbdce7",
    "env-heat": "#e2a23c",
    "env-heat-glow": "#ffc47c",
    "env-heat-wisp": "#f9d3a3",
    "env-wind": "#9db8a2",
    "env-wind-line": "#d1e3ed",
    "env-leaf": "#8fae7e"
  },
  /* Usage Inspector 3.1 缓存命中率四档语义色（WCAG 2.1 四宿主主题实测 ≥4.5:1；纯常量表，
   * 宿主无对应语义变量，不虚构 --color-* 映射，同 scene 族不进 zuUiDecl）。 */
  cache: {
    high: { light: "#166534", dark: "#40d19a" },
    good: { light: "#806000", dark: "#d9ce76" },
    low: { light: "#985209", dark: "#f1b35c" },
    vlow: { light: "#a62b25", dark: "#ed8b81" }
  },
  /* Issue #862 主/子代理归属双色（Usage Inspector 3.2；纯常量表，同 cache 族，
   * 不进 zuUiDecl）。只表达归属分区，不与模型色/速度档色/缓存档位混用。 */
  agent: {
    main: { light: "#71869e", dark: "#93a5ba" },
    child: { light: "#7864c4", dark: "#a99bf0" }
  },
  /* 字号族：只引用宿主 --text-ui-*，回退按 --ui-font-size 基准 ±Npx（spec §2.3：2xs−5、xs−4、sm−2、caption−1、base 0、lg+2、xl+4）。 */
  fs: {
    "fs-2xs": "var(--text-ui-2xs,calc(var(--ui-font-size,14px) - 5px))",
    "fs-xs": "var(--text-ui-xs,calc(var(--ui-font-size,14px) - 4px))",
    "fs-sm": "var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px))",
    "fs-caption": "var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px))",
    "fs-base": "var(--text-ui-base,calc(var(--ui-font-size,14px) + 0px))",
    "fs-lg": "var(--text-ui-lg,calc(var(--ui-font-size,14px) + 2px))",
    "fs-xl": "var(--text-ui-xl,calc(var(--ui-font-size,14px) + 4px))"
  },
  /* 间距族：宿主无 spacing 变量，本系统定义的 px 常量；只供新写的公共原语使用。 */
  sp: {
    "sp-1": "4px",
    "sp-2": "6px",
    "sp-3": "8px",
    "sp-4": "10px",
    "sp-5": "12px",
    "sp-6": "16px",
    "sp-7": "20px",
    "sp-8": "24px"
  },
  /* 圆角族：映射宿主 --radius-*（tooltip 10px、面板 12px 等既有特例圆角保持原值，不进本表）。 */
  r: {
    "r-sm": "var(--radius-sm,0.25rem)",
    "r-md": "var(--radius-md,0.375rem)",
    "r-lg": "var(--radius-lg,0.5rem)",
    "r-xl": "var(--radius-xl,0.75rem)"
  },
  /* 阴影族：取插件现行浮层阴影值（.tip 浮层族 06 分片共享规则；设置面板 inset+双层）。 */
  sh: {
    "sh-popover": "0 10px 28px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3)",
    "sh-panel": "inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38),0 1px 3px rgba(0,0,0,.28)"
  },
  /* 动效族：时长与缓动。全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」，不设降级。 */
  dur: {
    "dur-fast": "120ms",
    "dur-base": "180ms",
    "dur-slow": "240ms",
    "ease": "cubic-bezier(.2,0,0,1)"
  },
  /* 层级族：七级语义现值，只命名不调值。 */
  z: {
    "z-base": "1",
    "z-sticky": "20",
    "z-bar": "50",
    "z-dropdown": "2147483000",
    "z-popover": "2147483646",
    "z-modal": "2147483647",
    "z-tooltip": "2147483646"
  }
};
/* 插件自有根节点清单（纯数据）：Token 只定义在这些根上，后代继承；不写 :root、html、body 与宿主类。
 * 覆盖：状态条根；设置面板与 body 级浮层（与 06 分片 no-drag 联合规则同集合）；全部 tooltip 根
 * （01 分片的 tip 家族、06 分片的 zusage-tip-root、01 分片的 zu-sv-portal、05-resmon-tooltip 的 zu-rc-tip）；
 * 资源中心根；挂在宿主 DOM 里的 chip、气泡与增强元素；HUD 悬停镜头气泡（.zu-hud-lens，body 级可点击气泡、自带 no-drag）；
 * 账号管家顶栏胶囊与轻面板（v536，类选择器登记，自身带 no-drag 声明）。
 * 新增 body 级浮层根时与 no-drag 规则、启动自清三处同步。 */
var ZU_UI_ROOTS = [
  ".zusage-root",
  ".zusage-panel", ".zu-settings", ".zu-settings-backdrop", ".zu-more-panel", ".zu-mp-ov", ".zu-mp-host", ".zu-compact-dlg", ".zu-rot-pk-dlg", ".zu-qd-dlg", ".zu-ud-dlg", ".zu-pet-lib-dlg", ".zu-pet3-menu", ".zu-pet3-dlg", ".zu-pet3-chat", ".zu-trace-panel", ".zu-hud-lens", ".zu-arc-logdlg", ".zusage-exc", ".zu-pico-ov",
  ".tip", ".zusage-tip-root", ".zu-sv-portal", ".zu-rc-tip",
  ".zu-rc-root", ".zu-rc-menu",
  ".zu-quota", ".zu-git", ".zu-tsb", ".zu-ctxrst", ".zu-enhance", ".zu-ctxpct", ".zu-sysm",
  ".zu-rot-livetip", ".zu-peak-banner",
  "[data-zusage-deterministic]", "[data-zusage-open-folder]",
  ".zu-subrate", ".zu-wfrun", ".zu-substat",
  ".zu-tbr", ".zu-arch", ".zu-proj-run", ".zu-smooth-caret", ".zu-ghost-overlay", ".zu-mascot-stage",
  ".zu-ah-root"
];
ZU_UI_ROOTS.push(".zu-theme-cfg"); /* zu-theme-wire：主题「自定义配置」弹框（body 直挂根，05-theme-center） */
function zuUiDecl() {
  var fams = ["color", "fs", "sp", "r", "sh", "dur", "z"];
  var out = "", i, k, fam, v, val;
  for (i = 0; i < fams.length; i++) {
    fam = ZU_TOKENS[fams[i]];
    for (k in fam) {
      if (!Object.prototype.hasOwnProperty.call(fam, k)) continue;
      v = fam[k];
      /* 颜色 Token 只做宿主变量的透传、不带注册表回退：宿主变量读不到（移动远控页等无宿主变量的文档）时该 Token
       * 在计算值阶段无效，消费处 `var(--zu-ui-c-<T>,var(--color-<host>,原回退))` 回落到原回退——取值与迁移前逐处相同。
       * 若带注册表回退，一个 Token 的单一回退会盖掉全仓 157 种各处原有回退写法（实测 1040 处无一相同）。 */
      if (fams[i] === "color") val = v.host ? "var(" + v.host + ")" : String(v.fallback);
      else val = String(v);
      out += (out ? ";" : "") + "--zu-ui-" + k + ":" + val;
    }
  }
  return out;
}
function zuUiTokensCss() {
  return ZU_UI_ROOTS.join(",") + "{" + zuUiDecl() + "}";
}
function zuUiStyleClass() {
  return "zu-ui-style";
}
function zuUiEnsureStyle(doc) {
  if (!doc || typeof doc.createElement !== "function") return null;
  var existing = null;
  try { existing = doc.querySelector("style." + zuUiStyleClass()); } catch (e) { existing = null; }
  if (existing) return existing;
  var parent = doc.head || doc.documentElement || doc.body || null;
  if (!parent || typeof parent.appendChild !== "function") return null;
  var el = doc.createElement("style");
  el.className = zuUiStyleClass();
  el.textContent = zuUiTokensCss();
  parent.appendChild(el);
  return el;
}
function zuUiRemoveStyle(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return;
  var els = null;
  try { els = doc.querySelectorAll("style." + zuUiStyleClass()); } catch (e) { return; }
  for (var i = 0; els && i < els.length; i++) {
    var el = els[i];
    try {
      if (el.parentNode && typeof el.parentNode.removeChild === "function") el.parentNode.removeChild(el);
      else if (typeof el.remove === "function") el.remove();
    } catch (e) { }
  }
}
/* 公共图标注册表：名字 → 24×24 viewBox 内部片段（线性、currentColor、线宽 1.7 由 zuIcon 统一给出；
 * grip 自带 stroke-width 覆盖属既有特例，逐字保留）。初始内容为 05-resmon-registry 迁入的全部图标，另加 dot 兜底。 */
var ZU_ICONS = {
  dot: '<circle cx="12" cy="12" r="4"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  memory: '<rect x="3" y="6" width="18" height="10" rx="2"/><path d="M7 10v2m5-2v2m5-2v2M6 16v3m4-3v3m4-3v3m4-3v3"/>',
  storage: '<rect x="4" y="3" width="16" height="18" rx="3"/><circle cx="12" cy="10" r="3"/><path d="m14 12-3 4m-3 2h.01m4 0h.01"/>',
  network: '<path d="M7 3v18m-4-4 4 4 4-4m6 4V3m-4 4 4-4 4 4"/>',
  diskIo: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 2 4 3 8 3s8-1 8-3V5M4 12v7c0 2 4 3 8 3s8-1 8-3v-7"/>',
  gpu: '<rect x="3" y="5" width="18" height="13" rx="2"/><circle cx="9" cy="11.5" r="3"/><circle cx="16" cy="11.5" r="3"/><path d="M7 18v3m4-3v3m4-3v3"/>',
  temperature: '<path d="M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0zM12 8v9"/><circle cx="12" cy="18" r="1"/>',
  battery: '<rect x="3" y="6" width="16" height="12" rx="2"/><path d="M21 10v4M6 9h9v6H6z"/>',
  processes: '<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  uptime: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  performance: '<path d="M2 12h5l3-7 4 14 3-7h5"/>',
  activity: '<path d="M2 12h5l3-7 4 14 3-7h5"/>',
  monitor: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M12 16v4m-5 1h10"/>',
  app: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 8h18M7 5.5h.01m3 0h.01"/>',
  puzzle: '<path d="M3 9V4h6a3 3 0 1 1 6 0h6v6a3 3 0 1 0 0 6v5h-6a3 3 0 1 0-6 0H3v-6a3 3 0 1 0 0-6z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l1 3 3 1 3 3-2 3 1 3-3 3-3-1-2 4-4-1-1-3-3-1-2-3 2-3-1-3 3-3 3 1z"/>',
  down: '<path d="m6 9 6 6 6-6"/>', up: '<path d="m6 15 6-6 6 6"/>',
  blocks: '<rect width="7" height="7" x="14" y="3" rx="1"/><path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"/>',
  left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>',
  warning: '<path d="M12 3 2 21h20L12 3zm0 6v5m0 3h.01"/>',
  pin: '<path d="M9 3h6l-1 7 4 4v2H6v-2l4-4-1-7zm3 13v6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  refresh: '<path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>', check: '<path d="m5 12 4 4L19 6"/>',
  grip: '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="3"/>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18m-9 0v12"/>',
  wrench: '<path d="M14 6a6 6 0 0 0-8 8L2 18l4 4 4-4a6 6 0 0 0 8-8l-4 4-4-4z"/>',
  zap: '<path d="m13 2-9 12h7l-1 8 10-12h-7z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  chartBars: '<path d="M5 20V11m7 9V4m7 16v-6"/>',
  chartLine: '<path d="m3 17 5-6 4 3 7-9m-4 0h4v4"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  detail: '<circle cx="11" cy="11" r="7"/><path d="M8.5 9.5h5M8.5 12.5h3.5"/><path d="m16.5 16.5 4 4"/>',
  /* v554：宠物库界面用——本仓库自绘的线性图标，不取自任何第三方图标数据 */
  plus: '<path d="M12 5v14M5 12h14"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  swap: '<path d="M4 8h13m0 0-3-3m3 3-3 3M20 16H7m0 0 3-3m-3 3 3 3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  pet: '<circle cx="7" cy="9" r="1.6"/><circle cx="12" cy="6.5" r="1.6"/><circle cx="17" cy="9" r="1.6"/><circle cx="4.5" cy="14" r="1.4"/><circle cx="19.5" cy="14" r="1.4"/><path d="M12 11c-2.8 0-5.5 2.6-5.5 5.4 0 1.5 1.2 2.6 2.7 2.6 1 0 1.8-.4 2.8-.4s1.8.4 2.8.4c1.5 0 2.7-1.1 2.7-2.6C17.5 13.6 14.8 11 12 11z"/>',
  /* v652：联系与支持弹窗（specs/contact-support.md）——对话气泡 / 咖啡杯，取自设计原型线性稿 */
  chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H5l1.7-3.4A8.5 8.5 0 1 1 21 11.5Z"/><path d="M9 12h.01M15 12h.01" stroke-width="2.5"/>',
  /* 社区讨论侧栏入口（specs/community.md §3.2）：清单里社区视图的 icon 写作 message-square，路径取自
   * 05-project-icons-registry 的 Lucide 同名条目；登记键只许字母数字（zuUiLocalShape 的形状检查，
   * 带连字符会让随包图标就地更新整包被拒）故写作 messageSquare（T059 登记；此前借用 chat 气泡） */
  messageSquare: '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>',
  coffee: '<path d="M4 8h13v7a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 9h2a3 3 0 0 1 0 6h-2M3 23h17M8 4c-2-2 2-2 0-4M13 4c-2-2 2-2 0-4"/>',
  /* 领红包卡：红包线性图标（封口弧线让位给中心印章圆）——几何与 scripts/build_contact_qr.py::logo_svg_inner
   * 逐字相同，二维码中心图标与本图标同源（tests/test_contact_qr_assets.py 核对） */
  redpacket: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="M4 8.5q2.5 2.0312 5 2.793M15 11.293q2.5 -0.7617 5 -2.793"/><circle cx="12" cy="11.4" r="2.3"/>',
  /* v685：鸣谢与支持入口（specs/supporters.md）——心形，与 chat/coffee 同族线性稿 */
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  /* v694：项目行「运行中」转圈——宿主会话行转圈（animate-spin）同款 loader-circle 弧线；
   * 体内线宽覆盖先例＝grip/chat，2 在 12px 实效 ≈1px 与宿主 16px×1.5 视重相当 */
  loaderCircle: '<path d="M21 12a9 9 0 1 1-6.219-8.56" stroke-width="2"/>',
  /* v779（issue 903）：胶囊分界——剪刀 / 系统胶囊对 / 弱分界线（排序卡伪行用，path 数据不占分片 svg 棘轮） */
  scissors: '<circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M20 4 8.2 15.8M14.7 14.7 20 20M8.2 8.2 12 12"/>',
  capsules: '<rect x="3" y="7" width="7.5" height="10" rx="3.75"/><rect x="13.5" y="7" width="7.5" height="10" rx="3.75"/>',
  dividerLine: '<path d="M5 12h14"/>'
};
function zuIconBody(name) {
  return ZU_ICONS[name] || ZU_ICONS.dot;
}
function zuIcon(name, size, cls) {
  var s = typeof size === "number" && isFinite(size) && size > 0 ? size : 14;
  var c = cls ? String(cls).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;") : "";
  return '<svg class="zu-ico' + (c ? " " + c : "") + '" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + zuIconBody(name) + "</svg>";
}
function zuZ(level) {
  var v = ZU_TOKENS.z["z-" + level];
  return v == null ? "" : "var(--zu-ui-z-" + level + "," + v + ")";
}
/* 3.0 就地更新（规格 S5「代码变更局部 prepare→恢复状态→挂载验证→切换→回收」里「颜色走变量」的那一类）：overlay.js 的新一份
 * 与页面正在跑的这一份只差 Token／图标注册表的数据时，主进程不重注入，把已在主进程求值、核对过是纯数据的新注册表（JSON）
 * 交到 zuUiApplyLocal，在本代闭包里原地换掉（清空再写入，对象引用不变：各处缓存的 ZU_TOKENS.color 之类照旧有效）并重写
 * Token 样式表；实例、焦点、输入法、面板、滚动、hover 全部原样。流程：prepare（核对形状、新样式文本先在临时样式表上解析）→
 * 切换 → 验证（正式样式表读回）→ 失败按前值回滚 → 回收（摘临时样式表）。起点摘要对不上、形状不对、图标内容不安全、样式表
 * 解析不出预期条数：如实拒绝，主进程对这一窗回退整条重注入。这里收到的只是 JSON，页面不再求值任何代码。
 * 入口的挂载（zuUiEnsureLocalEntry）由 12 分片在实例创建时调用：本分片顶层零副作用不变。 */
function zuUiLocalPlain(value, depth) {   /* 纯数据：普通对象／数组／字符串／有限数字／布尔／null，不带原型链名字 */
  if (value === null) return true;
  var t = typeof value;
  if (t === "string" || t === "boolean") return true;
  if (t === "number") return isFinite(value);
  if (t !== "object" || depth > 4) return false;
  /* 按 toString 标签认「普通对象／数组」：Date、Map、类实例都不算；跨 realm 的 JSON 对象也算（主进程经 executeJavaScript 交来的就是） */
  if (Object.prototype.toString.call(value) !== (Array.isArray(value) ? "[object Array]" : "[object Object]")) return false;
  for (var k in value) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") return false;
    if (!zuUiLocalPlain(value[k], depth + 1)) return false;
  }
  return true;
}
function zuUiLocalValueOk(s) {   /* 会写进样式表声明的值：不允许能截断声明或引入外部资源的字符 */
  return typeof s === "string" && s.length > 0 && s.length <= 200 && !/[;{}<>`\\\n\r@]/.test(s) && !/url\s*\(|expression\s*\(|import/i.test(s);
}
function zuUiLocalIconOk(s) {   /* 图标片段：只认画布内的绘图元素，不带外链、脚本、样式、事件处理与 SMIL 动画 */
  return typeof s === "string" && s.length > 0 && s.length < 4096 && !/<\s*\/?\s*(script|iframe|object|embed|foreignObject|style|link|img|image|use|a|animate|animateTransform|set|svg|html|body|form|input|textarea|meta|base)\b/i.test(s)
    && !/\bon[a-z]+\s*=/i.test(s) && !/javascript:/i.test(s) && !/\b(href|xlink:href|src|style)\s*=/i.test(s);
}
function zuUiLocalShape(tokens, icons) {   /* 通过返回 null，否则返回拒绝原因 */
  var fam, k, v, extra, leaves, inDecl = { color: 1, fs: 1, sp: 1, r: 1, sh: 1, dur: 1, z: 1 };   /* inDecl 与 zuUiDecl 的族列表同一份：这些族会写进样式表声明 */
  var scalar = function (x) { return zuUiLocalValueOk(x) || (typeof x === "number" && isFinite(x)); };
  if (tokens !== null) {
    if (!zuUiLocalPlain(tokens, 0)) return "tokens";
    for (fam in tokens) {
      if (!Object.prototype.hasOwnProperty.call(tokens, fam)) continue;
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(fam) || !tokens[fam] || typeof tokens[fam] !== "object" || Array.isArray(tokens[fam])) return "tokens";
      for (k in tokens[fam]) {
        if (!Object.prototype.hasOwnProperty.call(tokens[fam], k)) continue;
        v = tokens[fam][k];
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(k)) return "tokens";
        if (inDecl[fam]) {   /* 进声明的族：color 是 {host, fallback}，其余是标量（对象会被 String() 成 "[object Object]"） */
          if (fam === "color") {
            if (!v || typeof v !== "object" || Array.isArray(v)) return "tokens";
            for (extra in v) if (extra !== "host" && extra !== "fallback") return "tokens";
            if (v.host !== undefined && v.host !== null && !(typeof v.host === "string" && /^--[A-Za-z0-9_-]+$/.test(v.host))) return "tokens";
            if (!zuUiLocalValueOk(v.fallback)) return "tokens";
          } else if (!scalar(v)) return "tokens";
        } else if (v !== null && typeof v === "object") {   /* 不进声明的族（scene／cache／agent）：可以按主题分档，叶子仍是合法值 */
          if (Array.isArray(v)) return "tokens";
          leaves = 0;
          for (extra in v) { if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(extra) || !scalar(v[extra])) return "tokens"; leaves++; }
          if (!leaves) return "tokens";
        } else if (!scalar(v)) return "tokens";
      }
    }
  }
  if (icons !== null) {
    if (!zuUiLocalPlain(icons, 0)) return "icons";
    for (k in icons) {
      if (!Object.prototype.hasOwnProperty.call(icons, k)) continue;
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(k) || !zuUiLocalIconOk(icons[k])) return "icons";
    }
  }
  return null;
}
function zuUiReplaceData(target, source) {   /* 原地替换：清空自有键再写入，对象引用不变 */
  var keys = Object.keys(target), i;
  for (i = 0; i < keys.length; i++) delete target[keys[i]];
  for (var key in source) if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key];
}
function zuUiLocalDeclCount(tokens) {   /* zuUiDecl 会写出的声明条数（与 zuUiDecl 的族列表同一份） */
  var fams = ["color", "fs", "sp", "r", "sh", "dur", "z"], n = 0, i, k;
  for (i = 0; i < fams.length; i++) {
    var fam = tokens[fams[i]];
    if (!fam || typeof fam !== "object") continue;
    for (k in fam) if (Object.prototype.hasOwnProperty.call(fam, k)) n++;
  }
  return n;
}
function zuUiApplyLocal(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, reason: "shape" };
  if (typeof patch.target !== "string" || !/^[0-9a-f]{64}$/.test(patch.target)) return { ok: false, reason: "target" };
  if (String(window.__zusageDigest || "") !== String(patch.base || "")) return { ok: false, reason: "base" };
  var tokens = patch.tokens === undefined || patch.tokens === null ? null : patch.tokens;
  var icons = patch.icons === undefined || patch.icons === null ? null : patch.icons;
  if (tokens && typeof tokens === "object" && !Object.keys(tokens).length) tokens = null;   // 空对象＝没有可应用的内容（绝不是「清空注册表」）
  if (icons && typeof icons === "object" && !Object.keys(icons).length) icons = null;
  if (!tokens && !icons) return { ok: false, reason: "empty" };
  var bad = zuUiLocalShape(tokens, icons);
  if (bad) return { ok: false, reason: bad };
  var doc = typeof document !== "undefined" ? document : null;
  var parent = doc && (doc.head || doc.documentElement || doc.body) || null;
  if (!doc || !parent || typeof doc.createElement !== "function" || typeof parent.appendChild !== "function") return { ok: false, reason: "dom" };
  /* prepare：登记新 Token（为了用同一份 zuUiTokensCss 生成文本），把文本放到临时样式表里解析 */
  var prevTokens = tokens ? JSON.parse(JSON.stringify(ZU_TOKENS)) : null, prevIcons = null;
  if (tokens) zuUiReplaceData(ZU_TOKENS, tokens);
  var css = "", expect = 0, probe = null, rules = -1, decls = -1;
  try { css = zuUiTokensCss(); expect = zuUiLocalDeclCount(ZU_TOKENS); } catch (e) { css = ""; }
  if (css) {
    try {
      probe = doc.createElement("style");
      probe.textContent = css;
      parent.appendChild(probe);
      if (probe.sheet && probe.sheet.cssRules) { rules = probe.sheet.cssRules.length; decls = rules === 1 && probe.sheet.cssRules[0].style ? probe.sheet.cssRules[0].style.length : -1; }
      else rules = -1;   /* 读不到 CSSOM（没有样式引擎的环境）：验证跳过，不以「读不到」当失败 */
    } catch (e) { rules = -2; }
  }
  /* 回收：临时样式表无论成败都摘掉 */
  try { if (probe && probe.parentNode) probe.parentNode.removeChild(probe); else if (probe && typeof probe.remove === "function") probe.remove(); } catch (e) { }
  if (!css || rules === -2 || rules > 1 || (rules === 1 && decls !== expect)) {
    if (tokens) zuUiReplaceData(ZU_TOKENS, prevTokens);
    return { ok: false, reason: "css", detail: rules > 1 || (rules === 1 && decls !== expect) ? "stylesheet parsed into " + rules + " rule(s), " + decls + " declaration(s); expected 1 and " + expect : null };
  }
  /* 切换：正式样式表换成新文本、图标注册表原地换新 */
  var el = null;
  try { el = zuUiEnsureStyle(doc); } catch (e) { el = null; }
  if (!el) { if (tokens) zuUiReplaceData(ZU_TOKENS, prevTokens); return { ok: false, reason: "style" }; }
  var prevCss = el.textContent;
  try { el.textContent = css; } catch (e) { if (tokens) zuUiReplaceData(ZU_TOKENS, prevTokens); return { ok: false, reason: "switch" }; }
  if (icons) { prevIcons = JSON.parse(JSON.stringify(ZU_ICONS)); zuUiReplaceData(ZU_ICONS, icons); }
  /* 验证：正式样式表读回——读得到的 CSSOM 必须是恰好一条规则、声明条数对得上 */
  var good = true;
  try {
    if (el.sheet && el.sheet.cssRules) {
      var live = el.sheet.cssRules;
      good = live.length === 1 && (!live[0].style || live[0].style.length === expect);
    }
  } catch (e) { good = false; }
  if (!good) {   /* 按前值回滚 */
    if (tokens) zuUiReplaceData(ZU_TOKENS, prevTokens);
    if (icons) zuUiReplaceData(ZU_ICONS, prevIcons);
    try { el.textContent = prevCss; } catch (e) { }
    return { ok: false, reason: "verify" };
  }
  try { window.__zusageDigest = patch.target; window.__zusageLocalRev = (window.__zusageLocalRev | 0) + 1; } catch (e) { }
  return { ok: true, gen: MY_GEN, localRev: window.__zusageLocalRev | 0, tokens: !!tokens, icons: !!icons, decls: expect };
}
function zuUiEnsureLocalEntry() {   /* 每 document 挂一次，幂等；整代卸载时由 03 分片只摘本代的 */
  if (typeof window === "undefined" || !window) return;
  if (window.__zusageLocalUpdate && window.__zusageLocalUpdate._zuGen === MY_GEN) return;
  var entry = function (patch) {
    try { return zuUiApplyLocal(patch); } catch (e) { return { ok: false, reason: "error", detail: String(e && e.message || e).slice(0, 120) }; }
  };
  entry._zuGen = MY_GEN;
  window.__zusageLocalUpdate = entry;
}
