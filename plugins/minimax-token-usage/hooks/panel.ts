import type { IconName, RenderTree, BoxProps } from '@minimax/mcode-plugin-extension';
import { Box, Button, Input, Progress, Svg, Switch, Tag, Text } from '@minimax/mcode-plugin-extension/ui';
import { companion, ornament, palMood, palRight, pals, selectedPals, symbol } from './band';
import type { PalButton } from './band';
import { activePacks, activePreset, defaultPackSchedule, packSection, presetIds, workLocale, workPacks, workPresets } from './metrics';
import { section, supported } from './enhanced';
import type { HostAgentStatus, Item, Preferences, Snapshot, Turn } from './metrics';
import { availableItems, cacheRate, contextLabel, countsLabel, currentSample, hostAgentStatusLabel, itemName, latest, nativeTotal,
  contextAlert, contextNames, contextParts, contextThreshold, count, toolSummary, exchangeLabel, exchangeRate, phrases, preferences, responsePrice, responseTiming, speedBands, speedTier, tierRange, scheduleLines, statusLabel, tokens, toolTimes } from './metrics';
import { validSessionExact } from './state';
import type { Inspect, QueryView } from './state';

type Shortcut = { key: string; range: Inspect['range']; days: number; group: 'projects' | 'models' };

type Panel = Snapshot & {
  taskButton: (turn: Turn, index: number, mode: 'turn' | 'agent', label: string) => RenderTree;
  gitButton?: QueryView['gitButton']; inspect: Inspect; onPress: NonNullable<QueryView['edit']>; utilities?: RenderTree;
  page: string; folded: boolean; version: string;
  navigationButton: (page: string, icon: IconName, label: string, shortcut?: Shortcut) => RenderTree;
  palButton: PalButton; foldButton: RenderTree; close: () => Promise<void>;
  refreshAgents?: () => void;
  packNotice: string; onSubmit: (kind: 'import' | 'schedule', value: string) => Promise<void>;
  save: (change: (current: Preferences) => Preferences) => Promise<void>;
  toggle: QueryView['toggle']; button: QueryView['button'];
};

type Page = [id: string, icon: IconName, zh: string, en: string];
const menu: [string, string, Page[]][] = [
  ['基础', 'Basics', [
    ['display', 'settings', '状态条显示', 'Display'], ['general', 'list', '通用', 'General'],
    ['carousel', 'clock', '状态轮播', 'Carousel'], ['companion', 'star', '像素伙伴', 'Pixel pal'],
  ]],
  ['数据与统计', 'Usage', [
    ['overview', 'kanban', '回答统计', 'Overview'], ['models', 'plugin', '模型用量', 'Models'],
    ['insights', 'calendar', '统计详情', 'Inspector'], ['tools', 'list', '工具与代理', 'Tools & agents'],
    ['system', 'kanban', '系统状态', 'System'], ['market', 'kanban', '离线行情', 'Offline market'], ['tools-extra', 'star', '增强工具', 'Utilities'],
    ['quota', 'calendar', '套餐额度', 'Plan'], ['git', 'branch', 'Git 状态', 'Git'],
  ]],
  ['维护', 'Info', [['about', 'info', '关于数据', 'About']]],
];

function heading(title: string) {
  return Text({ size: 'sm', weight: 'semibold', children: title });
}

function note(text: string) {
  return Text({ size: 'sm', tone: 'secondary', tabular: true, children: text });
}

function card(title: string, content: BoxProps['children'], prefs: Preferences, action?: RenderTree) {
  const spacing = prefs.density === 'compact' ? '1.5' : prefs.density === 'detail' ? '4' : '3';
  return Box({ direction: 'column', border: true, radius: 'lg', padding: spacing, gap: '2', children: [
    title && Box({ direction: 'row', align: 'center', wrap: true, gap: '1', justify: 'between',
      children: [heading(title), action] }), content,
  ] });
}

function choices<Key extends keyof Preferences>(panel: Panel, key: Key, title: string,
  options: [Preferences[Key], string][]) {
  return Box({ key, direction: 'column', gap: '1.5', children: [
    heading(title),
    Box({ direction: 'row', gap: '1', wrap: true, children: options.map(([value, label]) => {
      const active = panel.prefs[key] === value;
      return Box({ key: String(value), grow: true, radius: 'md', border: true,
        ...(active ? { background: '#5885f51a' as const } : {}),
        children: Button({ key: `${key}-${value}`, size: 'sm', label: `${active ? '◉' : '○'}  ${label}`,
          variant: 'plain', onPress: () => panel.save(current => ({ ...current, [key]: value, ...(key === 'barLayout' ? { compactBar: value !== 'classic' } : {}) })) }) });
    }) }),
  ] });
}

function setting(panel: Panel, key: 'compactBar' | 'showCounts' | 'showItemDetails' | 'showEnhance' | 'mergeSpeed' | 'separators' | 'carousel' | 'showCost' | 'showElapsed' | 'autoStats' | 'showResponse' | 'showProjectIcon' | 'showContextTips' | 'palSleep' | 'palNap' | 'palDecor' | 'workPackAuto' | 'showWorkSpeed', label: string) {
  return Switch({ key, label, checked: panel.prefs[key],
    onChange: value => panel.save(current => ({ ...current, [key]: value, ...(key === 'compactBar' ? { barLayout: value ? 'balanced' as const : 'classic' as const } : {}) })) });
}

function packSettings(panel: Panel) {
  const { prefs, now, save, packNotice } = panel;
  const zh = prefs.lang === 'zh';
  const locale = workLocale(prefs);
  const catalog = workPacks(prefs);
  const active = activePacks(prefs, now);
  const preset = activePreset(prefs, now);
  const description = workPresets[preset][zh ? 0 : 1];
  const counts = (pack: typeof catalog[number]) => Object.values(packSection(pack, locale)).reduce((sum, group) => sum + group.length, 0);
  const labels = active.slice(0, 4).map(pack => pack.label[prefs.lang]).join(' · ') + (active.length > 4 ? ' …' : '');
  return Box({ key: 'offline-packs', direction: 'column', gap: '2', children: [
    choices(panel, 'workPackLang', zh ? '词包语言' : 'Phrase language', [
      ['auto', zh ? '跟随界面' : 'Match UI'], ['zh', '中文'], ['en', 'English']]),
    choices(panel, 'workPackPreset', zh ? '排程外预设' : 'Default scene', presetIds.map(id => [id, workPresets[id][zh ? 0 : 1]])),
    setting(panel, 'workPackAuto', zh ? '按当地星期与时段自动切换预设' : 'Switch scenes by local weekday and time'),
    prefs.workPackAuto && note(zh ? '每行填星期、起止时间、预设 ID，最多 16 行。0 为周日，1 至 6 为周一至周六。按当前星期匹配，首条优先。'
      : 'Up to 16 rules. Use day digits, hours and scene ID. Sunday is 0. The first match for the current weekday wins.'),
    prefs.workPackAuto && note(presetIds.join(' · ')),
    prefs.workPackAuto && Input({ key: 'pack-schedule', rows: 3, label: zh ? '预设排程' : 'Scene schedule',
      value: prefs.workPackSchedule.join('\n'), placeholder: defaultPackSchedule[0], submitLabel: zh ? '保存排程' : 'Save schedule',
      onSubmit: value => panel.onSubmit('schedule', value) }),
    prefs.workPackAuto && Button({ key: 'pack-schedule-reset', size: 'sm', label: zh ? '恢复工作日与深夜排程' : 'Restore workday and overnight rules',
      onPress: () => panel.onSubmit('schedule', defaultPackSchedule.join('\n')) }),
    prefs.workPackAuto && packNotice === 'invalid-schedule' && note(zh ? '排程格式无效，已保留原排程。' : 'Invalid schedule. The previous rules are unchanged.'),
    prefs.workPackAuto && packNotice === 'schedule' && note(zh ? '排程已保存。' : 'Schedule saved.'),
    Box({ direction: 'column', padding: '2', radius: 'md', background: workPresets[preset][2], children: [
      heading(zh ? `当前预设 · ${description}` : `Current scene · ${description}`),
      note(labels || (zh ? '未勾选词包，使用内置短语。' : 'No packs selected. Standard phrases will be used.')),
      note(zh ? '预设只从勾选项中选取主题词包。没有相应词包时使用所有勾选项。手写时段短语优先。'
        : 'Scenes use matching packs within your selection, or all selected packs if none match. Scheduled custom lines take priority.'),
    ] }),
    heading(zh ? `离线词包 · 已选 ${prefs.workPackIds.length}/${catalog.length}` : `Offline packs · ${prefs.workPackIds.length}/${catalog.length} selected`),
    note(zh ? '显示所选语言下的短语条数。缺少对应语言或阶段时，使用同包内已有内容。' : 'Counts use the chosen language. Missing languages and phases fall back within the pack.'),
    Box({ direction: 'row', wrap: true, gap: '1', children: [
      Button({ key: 'pack-all', size: 'sm', label: zh ? '全选' : 'Select all', onPress: () => save(current => ({ ...current,
        workPackIds: workPacks(current).map(pack => pack.id) })) }),
      Button({ key: 'pack-none', size: 'sm', label: zh ? '清空选择' : 'Deselect all', onPress: () => save(current => ({ ...current, workPackIds: [] })) }),
      Button({ key: 'pack-default', size: 'sm', label: zh ? '恢复随附词包' : 'Restore bundled packs', onPress: () => save(current => ({ ...current,
        workPackIds: workPacks({ workImports: [] }).map(pack => pack.id) })) }),
    ] }),
    ...catalog.map(pack => {
      const imported = prefs.workImports.some(entry => entry.id === pack.id);
      const label = pack.label[prefs.lang] + (pack.id === 'coding-full' && zh ? '（完整版）' : '');
      return Box({ key: `entry-${pack.id}`, direction: 'row', wrap: true, align: 'center', justify: 'between', gap: '1', children: [
        Switch({ key: imported ? `user-pack-${pack.id}` : `pack-${pack.id}`, label: `${label} · ${counts(pack)}`,
          checked: prefs.workPackIds.includes(pack.id), onChange: checked => save(current => ({ ...current,
            workPackIds: checked ? [...new Set([...current.workPackIds, pack.id])] : current.workPackIds.filter(id => id !== pack.id) })) }),
        imported && Button({ key: `delete-pack-${pack.id}`, size: 'sm', label: zh ? '删除导入包' : 'Remove import',
          onPress: () => save(current => ({ ...current, workImports: current.workImports.filter(item => item.id !== pack.id),
            workPackIds: current.workPackIds.filter(id => id !== pack.id) })) }),
      ] });
    }),
    heading(zh ? '离线导入' : 'Import offline'),
    note(zh ? '粘贴归档 JSON、数组或单包。自定义词包共限 32 KiB，同 ID 导入会更新内容并保留选项。随附词包只核对内容，不会重复保存。'
      : 'Paste an archive, array or pack. Custom packs share 32 KiB. Replacing an ID keeps its selection. Bundled entries are checked without storing duplicates.'),
    Input({ key: 'pack-import', rows: 4, label: zh ? '词包 JSON' : 'Packs JSON', submitLabel: zh ? '校验并保存' : 'Validate and save',
      placeholder: '{"id":"hello","label":{"zh":"问好","en":"Hello"},"phrases":{"zh":{"running":["你好"]},"en":{"running":["Hello"]}}}',
      onSubmit: value => panel.onSubmit('import', value) }),
    packNotice === 'import' && note(zh ? `校验通过，自定义词包已保存 ${prefs.workImports.length} 个。` : `Verified. ${prefs.workImports.length} custom packs saved.`),
    packNotice === 'invalid-import' && note(zh ? '导入失败，请核对 JSON、重复 ID 或容量。原选择和词包未更改。' : 'Check JSON, duplicate IDs and size. No packs or selections were changed.'),
  ] });
}

function choosePals(panel: Panel) {
  const { prefs, save } = panel;
  const zh = prefs.lang === 'zh';
  const selected = selectedPals(prefs.companion, prefs.palIds);
  const labels = zh ? ['紫猫', '机器人', '小狐', '蓝鸟', '绿龟', '蓝鲸', '小蟹', '蜜蜂'] : ['Cat', 'Bot', 'Fox', 'Bird', 'Turtle', 'Whale', 'Crab', 'Bee'];
  return Box({ direction: 'column', gap: '2', children: [
    heading(zh ? `自由组合 · 已点亮 ${selected.length}/${pals.length}` : `Custom group · ${selected.length}/${pals.length} active`),
    Box({ direction: 'row', wrap: true, gap: '2', children: pals.map((pet, index) => {
      const active = selected.includes(pet);
      return Box({ key: `choice-${pet}`, direction: 'column', gap: '1', align: 'center', padding: '1', border: true, radius: 'md', children: [
        Box({ direction: 'row', gap: '1', align: 'center', children: [
          companion(pet, palMood(panel, pet), 30, palRight(panel, pet)),
          Switch({ key: `pal-choose-${pet}`, label: labels[index], checked: active, onChange: checked => save(current => {
            const group = selectedPals(current.companion, current.palIds);
            const palIds = checked ? [...new Set([...group, pet])] : group.filter(id => id !== pet);
            return { ...current, companion: 'custom', palIds };
          }) }),
        ] }),
        active && Box({ key: `pal-pokes-${pet}`, direction: 'row', gap: '1', align: 'center', children: [
          panel.palButton('left', true, pet), panel.palButton('right', true, pet),
        ] }),
      ] });
    }) }),
    note(zh ? '按点亮顺序排列。关闭再点亮即可移到队尾。已选伙伴可分别轻戳。' : 'Pals appear in selection order. Toggle a pal off and on to move it to the end. Each selected pal can be poked on its own.'),
    choices(panel, 'palLayout', zh ? '队形' : 'Layout', [['row', zh ? '横排' : 'Row'], ['stack', zh ? '双层叠塔' : 'Two-tier stack']]),
    setting(panel, 'palNap', zh ? '主轮空闲 60 秒后打盹' : 'Nap after 60 seconds without main-turn activity'),
    setting(panel, 'palDecor', zh ? '显示昼夜像素摆件' : 'Show day and night decorations'),
    prefs.palDecor && Box({ direction: 'row', wrap: true, gap: '1', align: 'center', children: [ornament(panel, 30), panel.palButton('next'), panel.palButton('auto')] }),
    prefs.palDecor && note(zh ? '11 款摆件随当地时间切换，手动选择保持到下一个整点。' : '11 scenes follow local time. Manual changes last until the next hour.'),
    Box({ direction: 'row', gap: '1', wrap: true, children: [panel.palButton('left'), panel.palButton('right')] }),
    note(zh ? '状态栏 ‹ › 轻戳当前目标伙伴，⇄ 切换多伙伴目标；上方按钮直接轻戳单只伙伴。连续戳四下挠痒痒。↻ 切换摆件。'
      : 'Use ‹ and › in the bar to poke the current pal, and ⇄ to switch targets with several pals. Use the buttons above to poke one pal directly. Four quick pokes tickle it. Use ↻ to cycle decorations.'),
  ] });
}

function priority(panel: Panel) {
  const { prefs, save } = panel;
  const zh = prefs.lang === 'zh';
  const available = availableItems(supported);
  const order = prefs.order.filter(id => available.includes(id));
  const move = (id: Item, offset: number) => save(current => {
    const next = [...current.order];
    const visible = next.filter(item => available.includes(item));
    const other = visible[visible.indexOf(id) + offset];
    if (!other) return current;
    const index = next.indexOf(id);
    const target = next.indexOf(other);
    next[index] = other;
    next[target] = id;
    return { ...current, order: next };
  });
  return card(zh ? '状态栏项目排序与优先级' : 'Order & priority', [
    note(zh ? '用 ↑ ↓ 调整顺序，或点「置顶」移到首位。置顶不改变显示开关。'
      : 'Use ↑ ↓ to reorder or Move to top to put an item first. Visibility stays unchanged.'),
    supported && note(zh ? '紧凑模式按顺序最多显示前六个已开启且有数据的读数。点 … 查看其余读数。'
      : 'Compact layouts show up to the first six enabled readings with data. Press … to see the rest.'),
    ...order.map((id, index) => Box({ key: `row-${id}`, direction: 'row', align: 'center', justify: 'between',
      wrap: true, gap: '1', radius: 'sm', paddingY: '1', hover: { background: 'secondary' }, children: [
        Box({ direction: 'row', align: 'center', gap: '1.5', children: [
          symbol(id, prefs), Switch({ key: `show-${id}`, checked: !prefs.hidden.includes(id), label: itemName(id, prefs.lang),
            onChange: enabled => save(current => ({ ...current,
              hidden: [...current.hidden.filter(item => item !== id), ...enabled ? [] : [id]] })) }),
        ] }),
        Box({ direction: 'row', gap: '1', children: [
          Button({ key: `top-${id}`, label: zh ? '置顶' : 'Move to top', size: 'sm', disabled: index === 0,
            onPress: () => save(current => ({ ...current, order: [id, ...current.order.filter(item => item !== id)] })) }),
          Button({ key: `up-${id}`, label: '↑', size: 'sm', disabled: index === 0, onPress: () => move(id, -1) }),
          Button({ key: `down-${id}`, label: '↓', size: 'sm', disabled: index === order.length - 1, onPress: () => move(id, 1) }),
        ] }),
      ] })),
  ], prefs, Button({ key: 'reset-order', icon: 'refresh', label: zh ? '重置' : 'Reset', size: 'sm',
    onPress: () => save(current => ({ ...current, order: preferences().order, hidden: preferences().hidden })) }));
}

function display(panel: Panel) {
  const { prefs } = panel;
  const zh = prefs.lang === 'zh';
  return [
    card('', [
      choices(panel, 'lang', zh ? '状态语言' : 'Language', [['zh', '中文'], ['en', 'English']]),
      supported && choices(panel, 'barLayout', zh ? '单行布局' : 'Bar layout', [
        ['balanced', zh ? '均衡' : 'Balanced'], ['zcode', zh ? 'ZCode 原图' : 'ZCode'], ['classic', zh ? '经典' : 'Classic'],
      ]),
      supported && setting(panel, 'compactBar', zh ? '紧凑单行 · 窄屏优先' : 'Compact row for narrow windows'),
      supported && note(zh ? '均衡优先显示常用读数。ZCode 按记账数据附上轮数、会话数与请求数。点 … 展开全部读数、刷新、详情与增强工具。经典保留原间距和操作按钮。'
        : 'Balanced prioritizes common readings. ZCode adds recorded turns, sessions and calls. Press … for all readings, refresh, details and utilities. Classic keeps the original spacing and actions.'),
      choices(panel, 'style', zh ? '状态条样式' : 'Style', [
        ['default', zh ? '默认' : 'Default'], ['pill', zh ? '药丸' : 'Pills'], ['mini', zh ? '精简' : 'Minimal'],
      ]),
      prefs.style === 'mini' && note(zh ? '精简模式缩小字号，略去附加次数。' : 'Minimal mode uses smaller text and omits extra counts.'),
      prefs.style === 'pill' && supported && setting(panel, 'mergeSpeed', zh ? '合并速度与下一项' : 'Merge speed with the next pill'),
      supported && choices(panel, 'speedDisplay', zh ? '闪电读数' : 'Speed reading', [
        ['latest', zh ? '最近响应' : 'Last response'], ['session', zh ? '会话加权均速' : 'Session weighted mean'],
      ]),
      supported && prefs.speedDisplay === 'session' && note(zh
        ? '使用本地统计中的有效输出和总解码时长。历史不完整时标注并显示最近一次实测。'
        : 'Uses measured output and total decode time. An incomplete history falls back to the labeled latest sample.'),
      supported && setting(panel, 'showItemDetails', zh ? '显示逐项详情按钮' : 'Show per-item detail buttons'),
      supported && note(prefs.hoverDelay === 'off'
        ? (zh ? '悬停已关闭，直接点读数打开详情。' : 'Hover is off. Press a reading for details.')
        : (zh ? '按钮默认隐藏。点击 … 临时展开，或开启上方开关常驻显示。' : 'Press … to reveal the buttons temporarily, or enable them above to keep them visible.')),
      supported && setting(panel, 'showResponse', zh ? '显示最近响应速率行' : 'Show last response rate'),
      choices(panel, 'align', zh ? '水平对齐' : 'Alignment', [
        ['even', zh ? '均分对齐' : 'Even'], ['left', zh ? '居左对齐' : 'Left'], ['right', zh ? '居右对齐' : 'Right'],
      ]),
      note(zh ? '均分只分配剩余空间。超出宽度时横向滚动读数，刷新、统计和设置始终靠右。' : 'Even spacing shares extra room. Scroll the readings horizontally. Refresh, overview and settings stay on the right.'),
      choices(panel, 'density', zh ? '统计卡密度' : 'Density', [
        ['compact', zh ? '紧凑' : 'Compact'], ['standard', zh ? '标准' : 'Standard'], ['detail', zh ? '详细' : 'Detailed'],
      ]),
      choices(panel, 'unit', zh ? '数字单位' : 'Number format', [
        ['cn', '万 / 亿'], ['west', 'k / M / B'], ['full', zh ? '完整数字' : 'Exact'],
      ]),
      choices(panel, 'overflow', zh ? '溢出处理' : 'Overflow', [
        ['scroll', zh ? '横向滚动' : 'Scroll'], ['three', zh ? '前 3 项' : 'Top 3'], ['six', zh ? '前 6 项' : 'Top 6'],
      ]),
      note(zh ? '点 … 展开隐藏项。轮播开启时默认只显示一项。' : 'Press … to reveal more. Carousel shows one item at a time.'),
    ], prefs), priority(panel),
  ];
}

function turnDetails(turn: Turn, prefs: Preferences) {
  const { unit, lang } = prefs;
  const zh = lang === 'zh';
  return Box({ direction: 'column', gap: '1', children: [
    Box({ direction: 'row', align: 'center', gap: '2', wrap: true, children: [
      Tag({ label: statusLabel(turn, lang), tone: turn.status === 'error' ? 'danger' : turn.status === 'running' ? 'accent' : 'secondary' }),
      turn.agentId !== null && note(`${zh ? '子代理' : 'Agent'} ${turn.agentId.slice(0, 32)}`),
      turn.durationMs !== null && note(`${zh ? '整轮耗时' : 'Duration'} ${turn.durationMs} ms`),
      turn.characters !== undefined && note(`${turn.characters} ${zh ? '字符' : 'characters'}`),
    ] }),
    turn.usage ? note(countsLabel(turn.usage, unit, lang)) : turn.status !== 'running' && note(zh ? '本轮用量缺失' : 'Usage unavailable'),
  ] });
}

function speedTrend(history: number[], zh: boolean) {
  const minimum = Math.min(...history);
  const maximum = Math.max(...history);
  const points = history.map((speed, index) => {
    const position = history.length === 1 ? 90 : 6 + 168 * index / (history.length - 1);
    const height = maximum === minimum ? 23 : 38 - (speed - minimum) / (maximum - minimum) * 30;
    return [position.toFixed(1), height.toFixed(1)];
  });
  const [lastX, lastY] = points[points.length - 1];
  const path = points.map(point => point.join(',')).join(' ');
  const line = history.length < 2 ? '' : `<polygon points="6,44 ${path} 174,44" fill="url(#fade)"/>
    <polyline points="${path}" stroke="#239de0" stroke-width="2" stroke-linejoin="round" fill="none"/>`;
  const values = history.map(speed => speed.toFixed(1)).join(', ');
  return Svg({ key: 'speed-trend', width: 180, height: 46,
    alt: `${zh ? '性能趋势' : 'Speed trend'} (token/s) ${values}`.slice(0, 256),
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="46" viewBox="0 0 180 46">
      <defs><linearGradient id="fade" x2="0" y2="1"><stop stop-color="#239de0" stop-opacity=".28"/>
      <stop offset="1" stop-color="#239de0" stop-opacity=".03"/></linearGradient></defs>
      <path d="M3 8H177M3 23H177M3 38H177" stroke="currentColor" stroke-opacity=".13" stroke-dasharray="2 3"/>
      ${line}<circle cx="${lastX}" cy="${lastY}" r="3.6" fill="#ff9638" stroke="#fff" stroke-width="1.4"/>
    </svg>` });
}

function turnTimingCard(panel: Panel) {
  const { prefs, tools } = panel;
  const zh = prefs.lang === 'zh';
  const linked = responseTiming(panel);
  if (!linked || prefs.hidden.includes('turn')) return;
  const { timing, main } = linked;
  const tool = main && !prefs.hidden.includes('tools') ? toolTimes(tools, main) : undefined;
  const elapsed = (ms: number | null) => ms === null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
  const rows: [string, string, number | null, number, number][] = [
    ['request', zh ? '请求累计' : 'Request sum', timing.request, timing.requestSamples, timing.rows],
    ['decode', zh ? '解码累计' : 'Decode sum', timing.totalDecode, timing.decodeSamples, timing.rows],
    ['thinking', zh ? '思考累计' : 'Thinking sum', timing.thinking, timing.thinkingSamples, timing.rows],
  ];
  if (main?.durationMs != null) rows.unshift(['wall', zh ? '主轮经过' : 'Turn elapsed', main.durationMs, 1, 1]);
  if (tool?.calls) rows.push(['tools', zh ? '近期工具累计' : 'Recent tool sum', tool.timed ? tool.milliseconds : null, tool.timed, tool.calls]);
  const maximum = Math.max(1, ...rows.map(row => row[2] ?? 0));
  const tier = speedTier(timing.rate);
  return card(zh ? '最近一轮耗时分布' : 'Latest turn timings', [
    timing.rate && tier ? Text({ key: 'turn-rate', weight: 'semibold', size: 'sm', children:
      `${zh ? '加权均速' : 'Weighted mean'} ${timing.rate.toFixed(1)} token/s · ${tier[prefs.lang]} · ${timing.samples}/${timing.rows}` }) :
      note(zh ? '暂无配对的输出与解码样本' : 'No paired output and decode samples'),
    timing.rate && note(`${zh ? '实测输出' : 'Measured output'} ${tokens(timing.output, prefs.unit)} tokens · ${zh ? '配对解码' : 'Paired decode'} ${elapsed(timing.decode)}`),
    ...rows.map(([id, label, value, measured, total]) => value === null ? note(`${label} — · ${measured}/${total}`) :
      Progress({ key: `turn-time-${id}`, label, value, max: maximum, valueText: `${elapsed(value)} · ${measured}/${total}`, tone: 'accent' })),
    timing.request !== null && note(`${zh ? '平均请求耗时' : 'Mean request time'} ${elapsed(timing.request / timing.requestSamples)}`),
    note(zh ? '各条使用相同刻度，时长可重叠，不可相加。分数为已计时数/本轮助手记录数。' :
      'Shared scale. Times can overlap and must not be added. Coverage shows timed samples / assistant records.'),
    tool?.calls ? note(zh ? '工具仅计近期同主轮结果，分母为观察到的调用结果数，含并行调用。' :
      'Tools cover recent results from this main turn, including concurrent calls. The denominator counts observed results.') : undefined,
  ], prefs);
}

function performanceCard(panel: Panel) {
  const { prefs } = panel;
  const zh = prefs.lang === 'zh';
  const title = zh ? '生成性能' : 'Generation performance';
  const sample = currentSample(panel);
  if (!sample) return card(title, note(zh ? '本会话暂无有效速度样本' : 'No speed samples in this session yet'), prefs);
  const details = sample.performance;
  const tier = speedTier(sample.rate);
  const stamp = new Date(sample.at);
  const pad = (part: number) => String(part).padStart(2, '0');
  const time = sample.at > 0 ? `${stamp.getMonth() + 1}/${stamp.getDate()} ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}` : '';
  const duration = (ms: number | null) => ms === null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
  const datum = (label: string, value: string) => Box({ direction: 'column', gap: '1', grow: true, children: [
    Text({ size: 'xs', tone: 'secondary', children: label }),
    Text({ size: 'sm', weight: 'medium', tabular: true, children: value }),
  ] });
  return card(title, [
    Box({ direction: 'row', justify: 'between', align: 'center', gap: '1', wrap: true, children: [
      Text({ size: 'sm', weight: 'medium', truncate: true, children: details?.model ?? (zh ? '模型未记录' : 'Unknown model') }),
      time && Text({ size: 'xs', tone: 'secondary', tabular: true, children: time }),
    ] }),
    Box({ direction: 'row', justify: 'between', align: 'center', wrap: true, gap: '2', children: [
      Box({ direction: 'row', align: 'center', gap: '1', children: [
        Text({ key: 'sample-speed', size: 'lg', tabular: true, tone: '#259eea', weight: 'semibold', children: sample.rate.toFixed(1) }),
        note('token/s'),
      ] }),
      details?.average_tps && note(`${zh ? '近期均速' : 'Recent average'} ${details.average_tps.toFixed(1)} token/s`),
    ] }),
    tier && Box({ key: 'speed-bands', direction: 'row', wrap: true, gap: '1', children: [
      Text({ key: 'sample-tier', size: 'sm', tone: 'accent', weight: 'medium', children:
        `${zh ? '速度档' : 'Speed tier'} · ${tier[prefs.lang]} · ${tierRange(tier)} token/s` }),
      note(speedBands.slice().reverse().map(item => `${item.lo}+ ${item[prefs.lang]}`).join(' · ')),
    ] }),
    details && responsePrice(prefs, details.costUsd, details.estimateUsd) && note(responsePrice(prefs, details.costUsd, details.estimateUsd)),
    details?.thinking_duration_ms != null && note(zh ? `思考 ${details.thinking_duration_ms} ms（可能与解码、请求耗时重叠）`
      : `Thinking ${details.thinking_duration_ms} ms (may overlap decode and request time)`),
    details && Box({ direction: 'column', radius: 'md', padding: '2', gap: '1', background: '#219ce80d', children: [
      Text({ size: 'xs', tone: 'secondary', children: zh ? `性能趋势 · 最近 ${details.history.length} 次请求`
        : `Speed trend · Last ${details.history.length} ${details.history.length === 1 ? 'request' : 'requests'}` }),
      Box({ direction: 'row', justify: 'center', scrollX: true, children: speedTrend(details.history, zh) }),
      note(`${zh ? '最近实测（新 → 旧）' : 'Measured (newest first)'} · ${details.history.slice(-5).reverse().map(rate => rate.toFixed(1)).join(' / ')} token/s`),
    ] }),
    details && Box({ direction: 'row', gap: '2', wrap: true, children: [
      datum(zh ? '输出' : 'Output', details.output_tokens === null ? '—' : `${tokens(details.output_tokens, prefs.unit)} tokens`),
      datum(zh ? '解码耗时' : 'Decode time', duration(details.decode_ms)),
      datum(zh ? '请求耗时' : 'Request time', duration(details.duration_ms)),
    ] }),
  ], prefs, Text({ size: 'xs', tone: 'success', children: zh ? '● 最近实测' : '● Last measured' }));
}

function savingTip(kind: string, zh: boolean) {
  if (kind === 'tools') return zh ? '仅启用当前任务需要的工具，减少重复的工具定义。' : 'Enable just the tools needed for this task.';
  if (kind === 'thinking') return zh ? '拆分复杂任务，保留关键结论供后续步骤参考。' : 'Split complex tasks and carry forward key conclusions.';
  if (/tool|mcp|function|工具/i.test(kind)) return zh ? '只启用任务所需工具，限制日志和命令输出行数。' : 'Enable only needed tools and cap log or command output.';
  if (/system|instruction|rule|memory|skill|系统|规则|记忆/i.test(kind)) return zh ? '合并重复的项目规则，按需加载说明和技能。' : 'Consolidate repeated workspace instructions and load skills on demand.';
  if (/attach|image|media|附件|图像/i.test(kind)) return zh ? '只附上相关截图或片段，避免重复上传。' : 'Attach relevant crops or excerpts once.';
  if (/file|code|workspace|document|文件|代码/i.test(kind)) return zh ? '先检索符号，再读取相关行，避免整份文件重复进入上下文。' : 'Locate symbols first and read only the relevant lines.';
  if (/history|message|conversation|assistant|user|对话|历史|消息/i.test(kind)) return zh ? '提炼已确认的结论和待办，再开启新会话或手动压缩。' : 'Summarize decisions and tasks before starting a new session or compacting.';
  return zh ? '优先保留当前任务的必要信息，删除重复粘贴的材料。' : 'Keep task essentials and omit repeated excerpts.';
}

function contextTimeline(panel: Panel) {
  const history = panel.contextHistory ?? [];
  const zh = panel.prefs.lang === 'zh';
  if (history.length < 2) return;
  const points = history.filter(point => point.tokens !== undefined);
  const drops = points.slice(1).flatMap((point, index) => {
    const before = points[index].tokens!;
    if (point.tokens! >= before) return [];
    const time = new Date(point.at);
    const pad = (part: number) => String(part).padStart(2, '0');
    return [`${time.getMonth() + 1}/${time.getDate()} ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())} · ${before} → ${point.tokens} tokens`];
  });
  const amounts = history.map(point => point.tokens !== undefined ? tokens(point.tokens, panel.prefs.unit) : `${point.percent}%`);
  return Box({ key: 'context-history', direction: 'column', gap: '1', children: [
    heading(zh ? `上下文实测 · 最近 ${history.length} 次变化` : `Measured context · Last ${history.length} changes`),
    note(amounts.slice(-8).join(' → ')),
    drops.length > 0 && note(zh ? '最近用量下降 · 原因未知' : 'Recent decreases · Cause unknown'),
    ...drops.slice(-5).reverse().map(note),
  ] });
}

function modelBreakdown(panel: Panel) {
  const { prefs, sessionId, query } = panel;
  const zh = prefs.lang === 'zh';
  const data = sessionId && query.sessionId === sessionId ? query.dashboard : undefined;
  if (!data) return;
  const scopes = [
    ['turn', '最近记账轮', 'Latest recorded turn'], ['session', '当前会话', 'Session'],
    ['today', '今日', 'Today'], ['project', '当前项目', 'Project'],
  ] as const;
  const groups = scopes.flatMap(([key, cn, en]) => {
    const stat = data[key];
    if (!stat || (!stat.models?.length && !stat.rank)) return [];
    const count = stat.modelCount ?? 0;
    const label = zh ? cn : en;
    const project = key === 'project' && stat.project_name ? ` · ${stat.project_name}` : '';
    const caption = count > 0 ? `${label}${project} · ${count} ${zh ? '组' : 'groups'}` : `${label}${project}`;
    const days = key === 'today' ? 1 : 365;
    const range = key === 'today' ? 'all' : key;
    const period = days === 1 ? (zh ? '今日' : 'Today') : (zh ? '365 天' : '365 days');
    return [Box({ key: `mix-${key}`, direction: 'column', gap: '1', children: [
      Box({ direction: 'row', align: 'center', justify: 'between', wrap: true, children: [
        heading(caption), panel.navigationButton('insights', 'calendar', `${zh ? '查看排行' : 'Rankings'} · ${period}`,
          { key, range, days, group: 'models' }),
      ] }),
      stat.rank && note(`${zh ? '已归属项目用量排名' : 'Rank among attributed projects'} #${stat.rank} / ${stat.projectCount}`),
      ...(stat.models ?? []).map((row, index) => {
        const share = stat.total_tokens > 0 && row.tokens !== null && row.tokens <= stat.total_tokens
          ? Math.round(1000 * row.tokens / stat.total_tokens) / 10 : null;
        const value = `${tokens(row.tokens, prefs.unit)} tokens · ${row.rate === null ? '—' : row.rate.toFixed(1) + ' token/s'}`;
        return share === null ? note(`${row.name} · ${value}`) : Progress({ key: `share-${key}-${index}`,
          label: row.name, value: share, max: 100, valueText: `${share}% · ${value}`, tone: 'accent' });
      }),
    ] })];
  });
  if (!groups.length) return;
  return card(zh ? '模型占比与实测均速' : 'Model shares & measured speed', [
    note(zh ? '展示各范围用量最高的三组。点击排行预选查询范围，再点查询。' : 'Top three groups per scope. Open rankings to select a range, then query.'),
    query.dashboardSnapshot && note(zh ? '上次统计快照' : 'Previous snapshot'),
    ...groups,
  ], prefs, panel.navigationButton('insights', 'calendar', zh ? '项目排名 · 365 天' : 'Project ranks · 365 days',
    { key: 'projects', group: 'projects', days: 365, range: 'all' }));
}

function overview(panel: Panel, queryView: QueryView) {
  const { sessionId, usage, turns, prefs, model, tools } = panel;
  const { lang, unit } = prefs;
  const zh = lang === 'zh';
  const main = latest(turns, sessionId);
  const children = turns.filter(turn => turn.sessionId === sessionId && turn.agentId !== null).reverse();
  const context = usage?.context;
  const rate = cacheRate(usage?.totals);
  const breakdown = contextParts(context);
  const used = count(context?.tokens), limit = count(context?.window);
  const classified = breakdown.reduce((n, part) => n + part.tokens, 0);
  const shareBase = used && classified <= used ? used : null;
  const partName = (part: typeof breakdown[number]) => contextNames[part.kind][zh ? 0 : 1];
  return [
    supported && panel.speed?.sessionId === sessionId && panel.speed.paused && note(zh
      ? '本会话自动采样已暂停。点击「刷新统计」并确认本地查询后可恢复。'
      : 'Automatic sampling paused. Refresh statistics and allow the local query to resume.'),
    supported && performanceCard(panel),
    supported && turnTimingCard(panel),
    card(zh ? '主会话累计' : 'Main session', [
      usage?.totals ? [
        Text({ size: 'lg', weight: 'semibold', tabular: true, children: `${tokens(nativeTotal(usage.totals), unit)} tokens` }),
        note(countsLabel(usage.totals, unit, lang)),
      ] : note(usage ? (zh ? '暂无累计数据' : 'No totals yet') : (zh ? '读取失败，等待下次刷新' : 'Usage unavailable. Refresh to retry.')),
      rate !== null && Progress({ label: zh ? '缓存读取率' : 'Cache read', value: rate, max: 100, valueText: `${rate}%`, tone: 'accent' }),
      note(zh ? '宿主累计不含子代理和扩展调用。供应商未上报的明细可能记为 0。' : 'Host totals exclude subagents and extensions. Unreported values may be zero.'),
    ], prefs),
    supported && section(queryView),
    supported && modelBreakdown(panel),
    card(zh ? '最近主轮' : 'Latest turn', [
      main ? turnDetails(main, prefs) : note(zh ? '尚未观察到主轮' : 'No main turn observed yet'),
      note(`${zh ? '本会话自启用起观察到的工具调用' : 'Tool calls observed since activation'} ${tools.sessionId === sessionId ? tools.total : 0}`),
    ], prefs),
    card(zh ? '上下文构成' : 'Context', [
      note(`${contextLabel(context, lang)} · ${zh ? '已用' : 'Used'} ${tokens(context?.tokens, unit)} · ${zh ? '容量' : 'Window'} ${tokens(context?.window, unit)}`),
      typeof context?.percent === 'number' && context.percent >= 0 && Progress({ label: zh ? '窗口占用' : 'Window used',
        max: 100, value: Math.min(context.percent, 100), valueText: `${context.percent}%`,
        tone: contextAlert(context, prefs) ? 'warning' : 'accent' }),
      contextAlert(context, prefs) && Text({ size: 'sm', tone: 'warning', children: `${zh ? '已达到提醒值' : 'Threshold reached'} · ${prefs.contextWarning === 'custom' ? prefs.contextThreshold : `${prefs.contextWarning}%`}` }),
      contextTimeline(panel),
      used !== null && limit !== null && note(used <= limit ? `${zh ? '剩余' : 'Remaining'} ${tokens(limit - used, unit)} tokens`
        : `${zh ? '超出容量' : 'Over capacity'} ${tokens(used - limit, unit)} tokens`),
      breakdown.length ? note(breakdown.map(part => `${part.kind} ${tokens(part.tokens, unit)}`).join(' · ')) : note(zh ? '构成待测' : 'Breakdown pending'),
      breakdown.length > 0 && used !== null && classified !== used && note(classified > used ?
        (zh ? '分项合计超过已用量，可能重叠，未计算占比。' : 'Parts exceed usage and may overlap. Shares unavailable.')
        : `${zh ? '未分类' : 'Unclassified'} ${tokens(used - classified, unit)} tokens`),
      prefs.showContextTips && classified > 0 && heading(`${zh ? '优先检查' : 'Review first'} · ${partName(breakdown[0])}`),
      ...breakdown.map((part, index) => Box({ key: `context-part-${part.kind}`, direction: 'column', gap: '1', children: [
        shareBase ? Progress({ key: `component-${index}`, label: partName(part), value: part.tokens, max: shareBase,
          valueText: `${tokens(part.tokens, unit)} tokens · ${Math.round(1000 * part.tokens / shareBase) / 10}%`, tone: 'accent' })
          : note(`${partName(part)} ${tokens(part.tokens, unit)} tokens`),
        prefs.showContextTips && part.tokens > 0 && note(savingTip(part.kind, zh)),
      ] })),
      model && note(`${zh ? '下一轮模型' : 'Next model'} ${model}`),
    ], prefs),
    card(zh ? '子代理' : 'Subagents', children.length ? [
      note(zh ? '自启用起，最近 12 个轮次' : 'Up to 12 recent turns since activation'),
      ...children.map(turn => turnDetails(turn, prefs)),
    ] : note(zh ? '自启用起尚未观察到子代理' : 'No subagents observed yet'), prefs),
  ];
}

function hostAgentsCard(panel: Panel) {
  const { prefs, sessionId, turns } = panel;
  const zh = prefs.lang === 'zh';
  const agents = panel.hostAgents ?? [];
  const tools = panel.tools.sessionId === sessionId ? panel.tools : undefined;
  const statusOrder: HostAgentStatus[] = ['running', 'waiting', 'pending', 'idle', 'completed', 'failed', 'killed'];
  const counts = statusOrder.map(status => [status, agents.filter(agent => agent.status === status).length] as const)
    .filter(([, amount]) => amount > 0);
  const tone = (status: HostAgentStatus) => status === 'running' ? 'accent' as const
    : status === 'waiting' || status === 'pending' ? 'warning' as const
    : status === 'completed' ? 'success' as const
    : status === 'failed' || status === 'killed' ? 'danger' as const : 'secondary' as const;
  const refresh = Button({ key: 'host-agents-refresh', size: 'sm', icon: 'refresh',
    label: zh ? '刷新子代理' : 'Refresh subagents', onPress: () => panel.refreshAgents?.() });
  return card(zh ? '宿主子代理' : 'Host subagents', panel.hostAgentsError
    ? note(zh ? '宿主子代理不可用：读取失败，可稍后刷新重试。' : 'Host subagents unavailable: could not read the list. Refresh to retry.')
    : !agents.length ? note(zh ? '本会话尚无子代理' : 'No subagents in this session') : [
      note(`${zh ? '总数' : 'Total'} ${agents.length}${counts.map(([status, amount]) => ` · ${hostAgentStatusLabel(status, prefs.lang)} ${amount}`).join('')}`),
      note(zh ? '状态来自宿主；耗时、用量和工具来自已观察轮次，不显示模型与费用。'
        : 'Status comes from the host. Duration, usage and tools come from observed turns; models and cost are not shown.'),
      ...agents.map((agent, index) => {
        const observed = turns.filter(turn => turn.sessionId === sessionId && turn.agentId === agent.id)
          .sort((left, right) => (left.startedAt ?? -1) - (right.startedAt ?? -1)).pop();
        const tool = observed ? toolTimes(tools ?? { sessionId, total: 0, recent: [] }, observed)
          : { calls: 0, timed: 0, milliseconds: 0, errors: 0, denied: 0 };
        return Box({ key: `host-agent-${index}`, direction: 'column', padding: '2', radius: 'sm', border: true, gap: '1', children: [
          Box({ direction: 'row', gap: '1', align: 'center', wrap: true, children: [
            Tag({ label: hostAgentStatusLabel(agent.status, prefs.lang), tone: tone(agent.status) }),
            Text({ size: 'sm', weight: 'medium', children: agent.description }),
          ] }),
          agent.type && note(`${zh ? '类型' : 'Type'} ${agent.type}`),
          agent.name && agent.name !== agent.description && note(`${zh ? '名称' : 'Name'} ${agent.name}`),
          agent.parentId && note(`${zh ? '上级' : 'Parent'} ${agent.parentId.length > 32 ? agent.parentId.slice(0, 32) + '…' : agent.parentId}`),
          agent.spawnedBy && note(`${zh ? '插件启动' : 'Plugin-started'} · ${agent.spawnedBy}`),
          observed ? [
            note(`${zh ? '整轮耗时' : 'Duration'} ${observed.durationMs === null ? '—' : `${observed.durationMs} ms`}`),
            observed.usage ? note(countsLabel(observed.usage, prefs.unit, prefs.lang)) : note(zh ? '本轮用量缺失' : 'Usage unavailable'),
            note(`${zh ? '近期工具' : 'Recent tools'} ${tool.calls} · ${tool.timed ? `${tool.milliseconds} ms` : '—'} · ${zh ? '错误' : 'Errors'} ${tool.errors} · ${zh ? '拒绝' : 'Denied'} ${tool.denied}`),
            Button({ key: `host-agent-task-${index}`, size: 'sm', label: zh ? '查看任务明细' : 'View task',
              onPress: () => panel.onPress(old => ({ ...old, task: { session: sessionId, turn: observed.turnId, agent: observed.agentId } })) }),
          ] : note(zh ? '尚未观察到该子代理本轮用量' : 'No observed usage yet'),
        ] });
      }),
    ], prefs, refresh);
}

function toolsPage(panel: Panel) {
  const { prefs, sessionId, turns } = panel;
  const zh = prefs.lang === 'zh';
  const tools = panel.tools.sessionId === sessionId ? panel.tools : undefined;
  const { groups, results: matched, timed, milliseconds: elapsed } = toolSummary(tools, prefs.toolOrder);
  const total = tools?.total ?? 0;
  const agents = tools?.agents;
  const children = turns.filter(turn => turn.sessionId === sessionId && turn.agentId !== null).reverse();
  const results = tools?.results ?? [];
  const active = turns.filter(turn => turn.sessionId === sessionId).sort((a, b) => (b.startedAt ?? -1) - (a.startedAt ?? -1));
  const chosen = panel.inspect.task;
  const current = chosen && chosen.session === sessionId ? active.find(turn => turn.turnId === chosen.turn && turn.agentId === chosen.agent) : undefined;
  const detail = current && results.filter(row => row.turn === current.turnId && row.agent === current.agentId);
  const sameAgent = current && results.filter(row => row.agent === current.agentId);
  const related = current && active.filter(turn => turn.agentId === current.agentId);
  const taskId = (turn: Turn) => `${turn.agentId === null ? (zh ? '主会话' : 'Main session') : `${zh ? '子代理' : 'Agent'} ${turn.agentId}`} · ${zh ? '轮次' : 'Turn'} ${turn.turnId}`;
  const taskView = current && detail && sameAgent && related && card(zh ? '所选任务明细' : 'Selected task', [
    heading(taskId(current)), turnDetails(current,prefs),
    note(zh ? `同一代理可见 ${related.length} 轮 · 最近工具 ${sameAgent.length} 项 · 本轮 ${detail.length} 项`
      : `${related.length} visible turns for this agent · ${sameAgent.length} recent tools · ${detail.length} in this turn`),
    ...sameAgent.slice().reverse().map((row,index) => Text({ key:`task-tool-${index}`,size:'sm',tabular:true,
      tone:row.status === 'error' ? 'danger' : row.status === 'denied' ? 'warning' : 'secondary',
      children:`${row.turn===current.turnId?(zh?'本轮':'This turn'):row.turn} · ${row.name} · ${row.status} · ${row.duration === null?'—':`${row.duration} ms`}` })),
    !detail.length && note(zh?'最近 24 条结果中没有匹配此任务的记录。':'No results for this task in the last 24 matches.'),
    supported && note(zh?'查看用量、实测速率和计价时，先选择范围，再点查询。按完整会话及任务标识匹配，旧数据库无法确认归属时无结果。':'Choose a scope, then press Query for usage, measured speed and cost. Attribution requires exact task and session IDs. Older databases may lack this information.'),
    supported && validSessionExact(sessionId) && validSessionExact(current.turnId) && (current.agentId===null || validSessionExact(current.agentId)) &&
      Box({direction:'row',wrap:true,gap:'1',children:[panel.taskButton(current,0,'turn',zh?'此轮用量与费用':'Turn usage & cost'),
        panel.taskButton(current,0,'agent',current.agentId===null?(zh?'主会话明细':'Main session details'):(zh?'此代理全部轮次':'All turns for this agent'))]}),
    Button({key:'task-clear',label:zh?'收起任务明细':'Close task',size:'sm',onPress:()=>panel.onPress(old=>({...old,task:null}))}),
  ],prefs);
  return [taskView,hostAgentsCard(panel),card(zh ? '工具调用' : 'Tool calls', [
    choices(panel, 'toolOrder', zh ? '按工具排序' : 'Sort tools by', [
      ['calls', zh ? '次数' : 'Calls'], ['duration', zh ? '累计耗时' : 'Duration'], ['errors', zh ? '错误与拒绝' : 'Issues']]),
    heading(`${total} · ${zh ? '主代理' : 'Main'} ${agents === undefined ? '—' : total - agents} · ${zh ? '子代理' : 'Agents'} ${agents ?? '—'}`),
    note(`${zh ? '错误' : 'Errors'} ${tools?.errors ?? 0} · ${zh ? '拒绝' : 'Denied'} ${tools?.denied ?? 0}`),
    note(zh ? '仅统计启用后观察到的调用。以下按已匹配的工具结果分组，耗时仅含实测值。'
      : 'Calls since activation. Groups use matched results and measured durations only.'),
    note(`${zh ? '已配对' : 'Matched'} ${matched}/${total} · ${zh ? '未配对' : 'Unmatched'} ${Math.max(0, total - matched)}`),
    note(`${zh ? '工具累计耗时' : 'Tool time sum'} ${timed ? `${elapsed} ms` : '—'} · ${zh ? '实测' : 'Timed'} ${timed}/${matched} · ${zh ? '均值' : 'Mean'} ${timed ? `${Math.round(elapsed / timed)} ms` : '—'}`),
    note(zh ? '并行工具的耗时会重叠，累计值可能大于整轮耗时。' : 'Concurrent tools can overlap. Summed durations can exceed turn duration.'),
    ...groups.map((group, index) => Box({ key: `tool-${index}`, direction: 'column', gap: '1', children: [
      Progress({ label: group.name === '…' ? (zh ? '其他工具' : 'Other tools') : group.name,
        value: group.calls, max: Math.max(group.calls, total), valueText: String(group.calls),
        tone: group.errors || group.denied ? 'warning' : 'accent' }),
      note(`${zh ? '错误' : 'Errors'} ${group.errors} · ${zh ? '拒绝' : 'Denied'} ${group.denied} · ${zh ? '实测' : 'Timed'} ${group.timed}/${group.calls}`),
      note(`${zh ? '累计' : 'Sum'} ${group.timed ? `${group.milliseconds} ms` : '—'} · ${zh ? '均值' : 'Mean'} ${group.timed ? `${Math.round(group.milliseconds / group.timed)} ms` : '—'}`),
    ] })),
  ], prefs), results.length > 0 && card(zh ? '近期工具结果 · 最多 24 条' : 'Recent tool results · Up to 24', [
    ...results.slice().reverse().map((row, index) => Text({ key: `tool-result-${index}`, size: 'sm', tabular: true,
      tone: row.status === 'error' ? 'danger' : row.status === 'denied' ? 'warning' : 'secondary',
      children: `${row.name} · ${row.agent === null ? (zh ? '主轮' : 'Main') : (zh ? '子代理' : 'Agent')} · ${row.status} · ${row.duration === null ? '—' : `${row.duration} ms`}` })),
  ], prefs), active.length > 0 && card(zh ? '任务记录' : 'Activity', [
    note(zh ? '轮次按开始时间倒序，工具统计仅计最近 24 条已配对结果。' : 'Latest starts first. Tools cover the last 24 matched results.'),
    ...active.map((turn, index) => {
      const tool = tools && toolTimes(tools, turn);
      return Box({ key: `task-${index}`, direction: 'column', padding: '2', radius: 'sm', border: true, gap: '1', children: [
        note(taskId(turn)),
        Button({key:`task-select-${index}`,size:'sm',label:zh?'查看任务明细':'View task',onPress:()=>panel.onPress(old=>({...old,task:{session:sessionId,turn:turn.turnId,agent:turn.agentId}}))}),
        heading(`${turn.agentId === null ? (zh ? '主轮' : 'Main turn') : (zh ? '子任务' : 'Subtask')} · ${statusLabel(turn, prefs.lang)}`),
        turn.startedAt !== null && note(`${new Date(turn.startedAt).toLocaleTimeString()} · ${turn.durationMs == null ? '—' : `${turn.durationMs} ms`}`),
        turn.usage && note(countsLabel(turn.usage, prefs.unit, prefs.lang)),
        tool && tool.calls > 0 && note(`${zh ? '近期工具' : 'Recent tools'} ${tool.calls} · ${tool.timed ? tool.milliseconds + ' ms' : '—'} · ${zh ? '错误' : 'Errors'} ${tool.errors} · ${zh ? '拒绝' : 'Denied'} ${tool.denied}`),
      ] });
    }),
  ], prefs), card(zh ? '子代理 · 最近 12 轮' : 'Agents · Last 12 turns', children.length ? children.map(turn => turnDetails(turn, prefs))
    : note(zh ? '尚未观察到子代理' : 'No subagents yet'), prefs)];
}

function content(panel: Panel): BoxProps['children'] {
  const { prefs, page } = panel;
  const zh = prefs.lang === 'zh';
  const queryView: QueryView = { ...panel, page: page === 'models' || page === 'quota' || page === 'git' || page === 'insights' || page === 'system' ? page : 'overview',
    lang: prefs.lang, density: prefs.density, edit: panel.onPress };
  switch (page) {
    case 'display': return display(panel);
    case 'general': return card(zh ? '状态栏细节' : 'Bar details', [
      supported && choices(panel, 'hoverDelay', zh ? '悬停等待 · Windows' : 'Hover delay · Windows', [
        ['100', '100 ms'], ['240', '240 ms'], ['500', zh ? '500 ms（默认）' : '500 ms (default)'], ['800', '800 ms'],
        ['1000', '1000 ms'], ['1500', '1500 ms'], ['2000', '2000 ms'],
        ['off', zh ? '关闭 · 仅点击' : 'Off · click only'],
      ]),
      supported && note(zh ? '所有状态格共用。点击 … 展开逐项详情按钮。关闭悬停后直接点读数。用量项会预选统计范围，点查询后取数。'
        : 'Applies to all items. Press … for detail buttons, or the reading itself when hover is off. Usage items select a range. Press Query to load it.'),
      supported && setting(panel, 'autoStats', zh ? '本地统计自动更新' : 'Automatically update local statistics'),
      supported && note(zh ? '速度可见时，在激活和主轮完成后读取本地统计。关闭后只取速度。拒绝授权或超时会暂停，手动刷新成功后恢复。'
        : 'When speed is visible, read local statistics on activation and after main turns. Off keeps speed only. A successful manual refresh resumes paused sampling.'),
      setting(panel, 'separators', zh ? '显示项目分隔线' : 'Show separators'),
      supported && setting(panel, 'showCounts', zh ? '显示轮数、会话数与请求次数' : 'Show turn, session and request counts'),
      supported && setting(panel, 'showCost', zh ? '显示与导出费用' : 'Show and export costs'),
      supported && prefs.showCost && choices(panel, 'currency', zh ? '费用币种' : 'Currency', [['USD', '$ USD'], ['CNY', '¥ CNY']]),
      supported && prefs.showCost && prefs.currency === 'CNY' && [
        Input({ key: 'exchange-rate', label: zh ? '1 美元兑换人民币（最多六位小数）' : 'CNY per USD (up to 6 decimals)',
          value: prefs.exchangeRate === null ? '' : String(prefs.exchangeRate), submitLabel: zh ? '保存' : 'Save',
          onSubmit: value => panel.save(current => ({ ...current, exchangeRate: exchangeRate(value) })) }),
        note(exchangeLabel(prefs)),
        note(zh ? '汇率由你填写，不联网。导出保留美元原值。' : 'Manual conversion, no network access. Exports keep USD amounts.'),
      ],
      setting(panel, 'showContextTips', zh ? '显示上下文节省建议' : 'Show context saving tips'),
      supported && note(zh ? '总览和悬浮卡按当前占用量给出建议。关闭后仍显示分项数据。' : 'Overview and hover tips follow current usage. Turning tips off keeps the breakdown.'),
      supported && setting(panel, 'showEnhance', zh ? '显示增强工具入口（星形按钮）' : 'Show utilities shortcut (star button)'),
      supported && setting(panel, 'showProjectIcon', zh ? '显示工作区图标' : 'Show workspace icon'),
      choices(panel, 'contextWarning', zh ? '上下文占用提醒' : 'Context warning', [
        ['70', '70%'], ['80', '80%'], ['90', '90%'], ['custom', zh ? '自定义' : 'Custom'], ['off', zh ? '关闭' : 'Off'],
      ]),
      prefs.contextWarning === 'custom' && Input({ key: 'context-threshold', label: zh ? '提醒值，如 85% 或 100k' : 'Threshold, e.g. 85% or 100k',
        value: prefs.contextThreshold, submitLabel: zh ? '保存' : 'Save',
        onSubmit: value => panel.save(current => ({ ...current, contextThreshold: contextThreshold(value) || current.contextThreshold })) }),
      prefs.contextWarning === 'custom' && note(zh ? `当前提醒值 ${prefs.contextThreshold}，输入无效时保持原值。只提醒，不改变宿主设置。` : `Active threshold ${prefs.contextThreshold}. Invalid edits keep this value. Alerts only.`),
      note(zh ? '设置保存在本机，所有会话共用。重置显示偏好会保留额度授权设置。' : 'Preferences apply to all sessions on this device. Reset keeps your quota setting.'),
      Button({ key: 'reset-display', label: zh ? '恢复默认显示' : 'Restore display defaults', size: 'sm', icon: 'refresh',
        onPress: () => panel.save(() => preferences()) }),
    ], prefs);
    case 'carousel': return card(zh ? '按顺序轮播指标' : 'Rotate metrics in order', [
      setting(panel, 'carousel', zh ? '开启轮播' : 'Enable carousel'),
      choices(panel, 'interval', zh ? '切换间隔' : 'Interval', [['5', '5 s'], ['10', '10 s'], ['20', '20 s']]),
      choices(panel, 'workMode', zh ? '主轮运行时附加短语' : 'Phrases during a main turn', [
        ['off', zh ? '关闭' : 'Off'], ['builtin', zh ? '内置' : 'Built-in'], ['custom', zh ? '自定义' : 'Custom'],
        ...supported ? [['coding', zh ? '写代码日常' : 'Coding'], ['packs', zh ? '离线词包' : 'Offline packs']] as [Preferences['workMode'], string][] : [],
      ]),
      prefs.workMode !== 'off' && choices(panel, 'phraseStyle', zh ? '短语样式' : 'Phrase style', [
        ['plain', zh ? '文字' : 'Plain'], ['chip', zh ? '胶囊' : 'Pill'], ['signal', zh ? '状态灯' : 'Light']]),
      prefs.workMode !== 'off' && note(zh ? '支持 {elapsed}、{tools}、{context}、{model}、{tps}。速度仅显示上次实测，隐藏的指标显示 —。'
        : 'Use {elapsed}, {tools}, {context}, {model} or {tps}. Speed is the last measurement. Hidden values show —.'),
      prefs.workMode === 'custom' && Input({ key: 'work-phrases', rows: 4, value: prefs.workPhrases.join('\n'),
        label: zh ? '每行一句，最多 32 句，每句 48 字。留空使用内置短语。' : 'One per line, up to 32 lines of 48 characters. Blank uses built-ins.',
        submitLabel: zh ? '保存短语' : 'Save phrases', onSubmit: value => panel.save(current => ({ ...current, workPhrases: phrases(value.split(/\r?\n/)) })) }),
      prefs.workMode !== 'off' && setting(panel, 'showElapsed', zh ? '显示主轮工作耗时' : 'Show elapsed main turn time'),
      supported && prefs.workMode !== 'off' && setting(panel, 'showWorkSpeed', zh ? '附加上次实测速率' : 'Append last measured speed'),
      supported && prefs.workMode === 'packs' && packSettings(panel),
      prefs.workMode !== 'off' && Input({ key: 'work-schedule', rows: 4, value: prefs.workSchedule.join('\n'),
        label: zh ? '本地时段排程，每行一个时段和短语' : 'Local schedule, one time range and phrase per line',
        placeholder: zh ? '22:00-06:00 夜间工作中' : '22:00-06:00 Night shift', submitLabel: zh ? '保存排程' : 'Save schedule',
        onSubmit: value => panel.save(current => ({ ...current, workSchedule: scheduleLines(value.split(/\r?\n/)) })) }),
      prefs.workMode !== 'off' && note(zh ? `已保存 ${prefs.workSchedule.length} 条。用 HH:MM-HH:MM 短语，支持跨夜。重叠时轮播，未匹配时用所选短语，无效行跳过。` : `${prefs.workSchedule.length} saved. Use HH:MM-HH:MM phrase. Overnight ranges work. Matches rotate, gaps use selected phrases, invalid lines are skipped.`),
      prefs.workMode !== 'off' && note(zh ? '开启轮播后，主轮运行时按切换间隔更新短语和耗时。' : 'With carousel enabled, phrases and elapsed time update at the selected interval.'),
      note(zh ? '轮播只切换已显示的指标。点 … 暂停并展开，点 − 继续轮播。' : 'Rotates visible metrics. Press … to expand and pause, then − to resume.'),
    ], prefs);
    case 'companion': return card(zh ? '伙伴外观' : 'Choose a pal', [
      choices(panel, 'companion', zh ? '状态栏左侧' : 'Left edge of the bar', [
        ['off', zh ? '关闭' : 'Off'], ['cat', zh ? '紫猫' : 'Cat'], ['bot', zh ? '机器人' : 'Bot'],
        ['fox', zh ? '小狐' : 'Fox'], ['bird', zh ? '蓝鸟' : 'Bird'], ['turtle', zh ? '绿龟' : 'Turtle'],
        ['pair', zh ? '双伙伴' : 'Pair'], ['quad', zh ? '四伙伴' : 'Quartet'], ['team', zh ? '五伙伴' : 'All five'],
        ['all', zh ? '八伙伴' : 'All eight'], ['custom', zh ? '自由组合' : 'Custom group'],
      ]),
      choices(panel, 'palSize', zh ? '伙伴尺寸' : 'Pal size', [
        ['small', zh ? '小' : 'Small'], ['normal', zh ? '标准' : 'Normal'], ['large', zh ? '大' : 'Large']]),
      setting(panel, 'palSleep', zh ? '夜间休息 · 本地 23:00–06:00' : 'Quiet hours · 23:00–06:00 local'),
      choosePals(panel),
      note(zh ? '表情跟随主轮工作、工具调用、完成或出错；每只伙伴独立记录轻戳与方向。夜间休息时闭眼，轻戳仍可互动。'
        : 'Faces reflect work, tool calls, completion and errors. Each pal keeps its own poke state and direction. Pals sleep during quiet hours but still respond to a poke.'),
    ], prefs);
    case 'models': return [card(zh ? '下一轮模型' : 'Next model', note(panel.model || '—'), prefs), supported && section(queryView)];
    case 'tools': return toolsPage(panel);
    case 'tools-extra': return panel.utilities;
    case 'quota': return [choices(panel, 'quotaMode', zh ? '状态栏额度口径' : 'Plan in status bar', [
      ['used', zh ? '已用' : 'Used'], ['remaining', zh ? '剩余' : 'Remaining']]), section(queryView)];
    case 'market': return panel.utilities;
    case 'system': return [panel.utilities,section(queryView)];
    case 'insights': case 'git': return section(queryView);
    case 'about': return card(zh ? '统计口径' : 'What is counted', [
      note(zh ? 'Token 合计包含输入、输出、缓存读和缓存写。缓存读取率为缓存读 ÷（输入 + 缓存读 + 缓存写）。'
        : 'Token totals include input, output, cache reads and writes. Cache rate = reads / (input + reads + writes).'),
      note(zh ? '工具统计仅计本会话启用后收到的调用事件，含子代理。不保存参数、回答或工具结果。'
        : 'Tool counts include subagent calls observed since activation. Arguments, answers and results are never saved.'),
      supported && note(zh ? '闪电旁可显示最近实测或本会话加权均速。30 秒后改用实时读数，归属和四项用量仍一致时可查看当日明细。'
        : 'Choose the latest sample or session mean. After 30 seconds, live counters retain same-day details only when the turn and all four counts match.'),
      supported && note(zh ? 'Git 与额度需在对应页面单独查询。额度查询仅在启用后点击时联网。'
        : 'Git and plan usage have separate queries. Plan usage goes online only after opt-in and a click.'),
    ], prefs);
    default: return overview(panel, queryView);
  }
}

export function panel(view: Panel) {
  const { prefs, page, folded } = view;
  const zh = prefs.lang === 'zh';
  const title = menu.flatMap(group => group[2]).find(entry => entry[0] === page);
  const dense = prefs.density === 'compact';
  return Box({ key: 'usage-panel', direction: 'column', gap: '3', padding: dense ? '2' : '3', children: [
    Box({ key: 'header', direction: 'row', align: 'center', wrap: true, gap: '2', children: [
      Text({ size: 'base', weight: 'semibold', children: zh ? '状态条设置' : 'Status bar' }),
      Tag({ label: view.version, tone: 'accent' }),
      Box({ grow: true }),
      view.foldButton,
      Button({ key: 'close', size: 'sm', variant: 'plain', icon: 'close', label: zh ? '关闭' : 'Close', onPress: view.close }),
    ] }),
    Box({ direction: 'row', align: 'start', gap: dense ? '2' : '3', children: [
      !folded && Box({ key: 'nav', shrink: false, direction: 'column', gap: '3', children:
        menu.map(([cn, en, entries]) => Box({ key: en, direction: 'column', gap: '1', align: 'start', children: [
          Text({ size: 'xs', tone: 'tertiary', children: zh ? cn : en }),
          ...entries.filter(([id]) => supported || !['git', 'quota', 'insights', 'system', 'market', 'tools-extra'].includes(id)).map(([id, icon, label, name]) =>
            view.navigationButton(id, icon, zh ? label : name)),
        ] })) }),
      Box({ key: `page-${page}`, grow: true, shrink: true, direction: 'column', gap: dense ? '2' : '3', children: [
        title && Text({ size: 'base', weight: 'semibold', children: title[zh ? 2 : 3] }), content(view),
      ] }),
    ] }),
  ] });
}
