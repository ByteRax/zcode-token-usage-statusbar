import type { Disposable, ExtensionContext, Json, PaneRenderEvent, Register, RenderTree, UiRenderEvent } from '@minimax/mcode-plugin-extension';
import { Box, Button } from '@minimax/mcode-plugin-extension/ui';
import { activePalTarget, band, decorIndex, lastResponse, newPalState, normalizePal, selectedPals } from './band';
import type { Pal, PalButton } from './band';
import { addSample, importPacks, packSchedule, releaseProbe } from './metrics';
import { itemName, projectIcon, projectKey, workspaceDrive } from './metrics';
import { cancel, keepHover, request, sampleHover, sampleSpeed, supported } from './enhanced';
import type { HostAgentInfo, Item, ToolEvent, TurnEvent } from './metrics';
import { dashboardOptions, dashboardView, measureContext, nativeMetrics, observe, observeEnhanceContext, preferences, resetEnhanceContext, sanitizeHostAgents, toolCall, turnKey } from './metrics';
import { panel } from './panel';
import type { Inspect, Scope } from './state';
import { visibleInspect } from './state';
import { initialInspect, insightArgs, noBackend } from './state';

export { state } from './state';

const paneId = 'minimax-token-usage-detail';

function workspaceDriveArg(path?: string): { [key: string]: Json } {
  const drive = workspaceDrive(path);
  return drive ? { workspace_drive: drive } : {};
}

function queryLocal(_args: Json, _options: { signal: AbortSignal }): Promise<never> {
  return noBackend();
}

async function render(ctx: ExtensionContext, event: UiRenderEvent<'above-prompt'> | PaneRenderEvent, next: () => Promise<RenderTree>) {
  if (event.site === 'pane' && event.id !== paneId) return next();
  const sessionId = ctx.session.id;
  const workspace = ctx.session.root || ctx.session.cwd;
  const [usage, display, enabled, icon] = await Promise.all([
    ctx.session.usage().catch(() => undefined), ctx.store.get('display').catch(() => undefined),
    supported && ctx.store.get('quota').catch(() => false),
    supported && event.site === 'above-prompt' && workspace && ctx.store.get(projectKey(workspace)).catch(() => undefined),
  ]);
  if (ctx.session.id !== sessionId || workspace !== (ctx.session.root || ctx.session.cwd)) return next();
  const prefs = preferences(display);
  const zh = prefs.lang === 'zh';
  let query = dashboardView(ctx.state.get('query'), supported ? ctx.state.get('speed') : undefined,
    sessionId, ctx.clock.now(), ctx.state.get('turns'), prefs);
  if (query.gitWorkspace && query.gitWorkspace !== projectKey(workspace)) {
    query = { ...query, gitAvailable: false, gitRepos: undefined, gitExpires: 0, gitHoverId: undefined,
      snapshots: { ...query.snapshots, git: undefined } };
  }
  const inspect = visibleInspect(ctx.state.get('inspect') as Inspect, prefs.showCost);
  const pal = normalizePal(ctx.state.get('pal'), selectedPals(prefs.companion, prefs.palIds), ctx.state.get('playUntil') ?? 0);
  const snapshot = {
    projectIcon: projectIcon(icon), playUntil: ctx.state.get('playUntil'), pal,
    speed: supported ? ctx.state.get('speed') : undefined,
    probe: supported ? ctx.state.get('probe') : undefined,
    hover: supported ? ctx.state.get('hover') : undefined,
    contextHistory: ctx.state.get('contextSession') === sessionId ? ctx.state.get('contextHistory') : [],
    sessionId, usage, prefs, query, turns: ctx.state.get('turns'), tools: ctx.state.get('tools'),
    model: ctx.session.model, hasRoot: Boolean(workspace), now: ctx.clock.now(), quota: enabled === true,
  };
  const button = (scope: Scope, label: string) => Button({
    key: `query-${scope}`, label, size: 'sm',
    ...(event.site === 'above-prompt' ? { variant: 'plain' as const, icon: 'refresh' as const } : {}),
    disabled: !sessionId || (query.pending && query.sessionId === sessionId),
    onPress: async () => {
      if (!supported || ctx.session.id !== sessionId) return;
      if (scope === 'quota' && await ctx.store.get('quota').catch(() => false) !== true) return;
      if (scope === 'git' && (!workspace || (ctx.session.root || ctx.session.cwd) !== workspace || query.sessionId !== sessionId || !query.gitAvailable)) return;
      await request({
        costKey: JSON.stringify(dashboardOptions(prefs)), turn: turnKey(ctx.state.get('turns'), sessionId), gitReady: query.gitAvailable,
        sessionId, scope, inspect, lang: prefs.lang, serial: query.serial, currentSession: () => ctx.session.id,
        ...(scope === 'git' ? { gitWorkspace: projectKey(workspace) } : {}),
        read: () => ctx.state.get('query'), update: change => ctx.state.update('query', change),
        updateSpeed: change => ctx.state.update('speed', change),
        resource: point => ctx.state.update('probe', old => ctx.session.id === sessionId ? addSample(old, sessionId, point) : old),
        now: () => ctx.clock.now(), after: (ms, callback) => ctx.clock.after(ms, callback),
        invalidate: () => ctx.ui.invalidate(),
        call: signal => queryLocal({ scope, session_id: sessionId, ...(scope === 'insights' ? { ...insightArgs(inspect), ...(!prefs.showCost ? { show_cost: false } : {}) }
          : scope === 'dashboard' ? { ...dashboardOptions(prefs), ...workspaceDriveArg(ctx.session.root || ctx.session.cwd) } : {}) }, { signal }),
      });
    },
  });
  const palButton: PalButton = (action, compact, pet) => {
    const poke = action === 'left' || action === 'right';
    const title = action === 'left' ? (zh ? '轻戳左侧' : 'Poke left') : action === 'right' ? (zh ? '轻戳右侧' : 'Poke right') :
      action === 'target' ? (zh ? '切换轻戳目标' : 'Switch poke target') :
      action === 'next' ? (zh ? '下一件摆件' : 'Next decoration') : (zh ? '跟随时间' : 'Use local time');
    const key = action === 'left' ? (pet ? `pal-poke-left-${pet}` : 'poke-pal') :
      action === 'right' ? (pet ? `pal-poke-right-${pet}` : 'poke-pal-right') :
      action === 'target' ? 'pal-target' : `pal-decor-${action}`;
    const symbol = action === 'left' ? '‹' : action === 'right' ? '›' : action === 'target' ? '⇄' : '↻';
    return Button({ size: 'sm', variant: compact ? 'plain' : 'default', key, label: compact ? symbol : title,
      onPress: async () => {
        if (ctx.session.id !== sessionId) return;
        const at = ctx.clock.now();
        const friends = selectedPals(prefs.companion, prefs.palIds);
        const sessionPal = (before: unknown) => {
          const raw = before && typeof before === 'object' ? before as { sessionId?: unknown } : undefined;
          return raw && raw.sessionId === sessionId
            ? normalizePal(raw, friends, ctx.state.get('playUntil') ?? 0) : newPalState(sessionId, at);
        };
        if (action === 'target') {
          if (friends.length <= 1) return;
          await ctx.state.update('pal', before => {
            const current = sessionPal(before);
            const currentTarget = activePalTarget(friends, current.target) || friends[0];
            const index = friends.indexOf(currentTarget as Pal);
            const nextTarget = friends[(index + 1) % friends.length];
            const nextReaction = current.pets[nextTarget];
            return { ...current, target: nextTarget, taps: nextReaction.taps, tappedAt: nextReaction.tappedAt, right: nextReaction.right };
          });
          return;
        }
        if (!poke) {
          await ctx.state.update('pal', before => {
            const current = sessionPal(before);
            return { ...current, decorAt: action === 'next' ? at : -1, decor: decorIndex(at, current) + 1 };
          });
          return;
        }
        let chosen: Pal | '' = '';
        let until = 0;
        await ctx.state.update('pal', before => {
          const current = sessionPal(before);
          const target = pet && friends.includes(pet) ? pet : activePalTarget(friends, current.target);
          if (!target) return current;
          chosen = target;
          const previous = current.pets[target];
          const chain = at >= previous.tappedAt && at - previous.tappedAt <= 1000 && previous.taps < 4;
          const nextReaction = { taps: chain ? previous.taps + 1 : 1, tappedAt: at, right: action === 'right', playUntil: at + 2000 };
          until = nextReaction.playUntil;
          const pets = { ...current.pets, [target]: nextReaction };
          const mirror = pets[pet ? (activePalTarget(friends, current.target) || target) : target] ?? nextReaction;
          return { ...current, pets, activeAt: at, taps: mirror.taps, tappedAt: mirror.tappedAt, right: mirror.right };
        });
        if (!poke || !chosen || ctx.session.id !== sessionId) return;
        const latest = normalizePal(ctx.state.get('pal'), friends, ctx.state.get('playUntil') ?? 0);
        await ctx.state.set('playUntil', Math.max(0, ...Object.values(latest.pets).map(reaction => reaction.playUntil)));
        const petTarget = chosen as Pal;
        const expected = until;
        ctx.clock.after(2000, () => {
          if (ctx.session.id !== sessionId) return;
          const latestPal = ctx.state.get('pal');
          if (!latestPal || latestPal.sessionId !== sessionId) return;
          if (normalizePal(latestPal, friends, 0).pets[petTarget]?.playUntil === expected) ctx.ui.invalidate();
        });
        if (prefs.palNap) ctx.clock.after(60000, () => {
          if (ctx.session.id === sessionId && ctx.state.get('pal').activeAt === at) ctx.ui.invalidate();
        });
      } });
  };
  if (event.site === 'above-prompt') {
    const refresh = supported ? button('dashboard', '') : Button({ key: 'refresh', size: 'sm', icon: 'refresh',
      label: '', variant: 'plain', onPress: () => ctx.ui.invalidate() });
    const expanded = ctx.state.get('expanded');
    const openButton = (page: string, item?: Item, label?: string) => Button({
      key: item ? `open-${item}` : page === 'tools-extra' ? 'enhance' : page === 'display' ? 'settings' : 'detail', variant: 'plain',
      ...(label !== undefined ? {} : { icon: item ? 'info' as const : page === 'tools-extra' ? 'star' as const : page === 'display' ? 'settings' as const : 'kanban' as const }),
      size: 'sm', label: label ?? '', disabled: page === 'insights' && (!sessionId || query.pending),
      onPress: async () => {
        if (ctx.session.id !== sessionId || (page === 'insights' && ctx.state.get('query').pending)) return;
        await ctx.state.set('page', page);
        if (page !== 'system') { releaseProbe(sessionId); if (ctx.state.get('probe').active) await ctx.state.update('probe',p=>({...p,active:false,serial:p.serial+1,error:'cancelled'})); }
        if (page === 'insights' && ctx.session.id === sessionId && !ctx.state.get('query').pending) {
          const range = item === 'turn' || item === 'session' || item === 'project' ? item : 'all';
          await ctx.state.set('inspect', { ...initialInspect, range, days: item === 'today' ? 1 : 365 });
        }
        if (ctx.session.id !== sessionId) return;
        const title = item ? `${itemName(item, prefs.lang)} · ${zh ? '详情' : 'Details'}` : page === 'tools-extra' ? (zh ? '增强工具' : 'Utilities') : page === 'display' ? (zh ? '状态条设置' : 'Status bar') : (zh ? '用量详情' : 'Usage');
        await ctx.ui.open({ id: paneId, title, focus: true });
      },
    });
    const pages: Record<Item, string> = { turn: 'insights', session: 'insights', project: 'insights', today: 'insights', all: 'insights',
      speed: 'overview', tools: 'tools', git: 'git', quota: 'quota', context: 'overview', cache: 'overview', model: 'models', system: 'system' };
    const bar = band(snapshot, expanded, {
      palButton,
      details: supported ? (id, label) => openButton(pages[id], id, label) : undefined,
      enhance: supported ? openButton('tools-extra') : undefined, refresh, detail: openButton('overview'), settings: openButton('display'),
      toggle: Button({ key: expanded ? 'less' : 'more', size: 'sm', variant: 'plain',
        icon: expanded ? 'minus' : 'more', label: '', onPress: () => ctx.state.update('expanded', value => !value) }),
    });
    return Box({ direction: 'column', children: [lastResponse(snapshot), bar, await next()] });
  }
  const failure = () => ctx.ui.toast(zh ? '设置保存失败' : 'Could not save settings', { tone: 'warning' });
  const page = ctx.state.get('page');
  const folded = ctx.state.get('folded');
  const extra: RenderTree | undefined = undefined;
  if (ctx.session.id !== sessionId) return next();
  let hostAgents: HostAgentInfo[] | undefined;
  let hostAgentsError = false;
  if (event.site === 'pane' && event.id === paneId && event.id === 'minimax-token-usage-detail' && page === 'tools') {
    try {
      const list = await ctx.agent.list();
      if (ctx.session.id !== sessionId) return next();
      hostAgents = sanitizeHostAgents(list);
    } catch {
      if (ctx.session.id !== sessionId) return next();
      hostAgentsError = true;
    }
  }
  const content = panel({
    ...snapshot, ...(event.site === 'pane' && page === 'tools' ? { hostAgents, hostAgentsError } : {}),
    page, folded, version: ctx.plugin.version, inspect, utilities: extra,
    refreshAgents: () => { if (ctx.session.id === sessionId) ctx.ui.invalidate(); },
    onPress: change => ctx.state.update('inspect', current => change(current as Inspect)),
    navigationButton: (id, icon, label, shortcut) => Button({ key: shortcut ? `inspect-${shortcut.key}` : `nav-${id}`, icon, size: 'sm', label,
      variant: page === id ? 'default' : 'plain', tone: 'accent', disabled: !!shortcut && query.pending,
      onPress: async () => {
        await ctx.state.set('page', id);
        if (id !== 'system') { releaseProbe(sessionId); if (ctx.state.get('probe').active) await ctx.state.update('probe',p=>({...p,active:false,serial:p.serial+1,error:'cancelled'})); }
        if (shortcut && sessionId === ctx.session.id && !ctx.state.get('query').pending) {
          await ctx.state.set('inspect', { ...initialInspect, range: shortcut.range, days: shortcut.days,
            tab: shortcut.group, rankGroup: shortcut.group, rankSort: 'tokens', rankOffset: 0 });
        }
      } }),
    taskButton: (turn, _index, mode, label) => Button({key:`task-query-${mode}`,size:'sm',label,disabled:query.pending,
      onPress: async () => {
        if (ctx.session.id !== sessionId || !supported || ctx.state.get('query').pending || !ctx.state.get('turns').some(item => item.sessionId===sessionId && item.agentId===turn.agentId && item.turnId===turn.turnId)) return;
        await ctx.state.set('page', 'insights');
        if (ctx.session.id!==sessionId || ctx.state.get('page')!=='insights') return;
        await ctx.state.set('inspect', { ...initialInspect, range:'all', days:366, tab:'records', sessionExact:sessionId,
          ...(turn.agentId===null ? {mainOnly:true} : {agentExact:turn.agentId}), ...(mode==='turn' ? {turnExact:turn.turnId} : {}),
          task:{session:sessionId,turn:turn.turnId,agent:turn.agentId} });
      }}),
    gitButton: (index, label, selected) => Button({ key: index < 0 ? 'git-all' : `git-repo-${index}`, size: 'sm',
      label, disabled: query.pending, variant: selected ? 'default' : 'plain', tone: selected ? 'accent' : 'secondary',
      onPress: () => ctx.state.update('query', current => current.sessionId === sessionId && ctx.session.id === sessionId &&
        (ctx.session.root || ctx.session.cwd) === workspace && current.serial === query.serial && !current.pending && current.gitRepos &&
        index >= -1 && index < current.gitRepos.length ? { ...current, gitSelection: index } : current) }),
    palButton, packNotice: ctx.state.get('packNotice'),
    onSubmit: async (kind, value) => {
      if (ctx.session.id !== sessionId) return;
      try {
        const current = preferences(await ctx.store.get('display'));
        const schedule = kind === 'schedule' ? packSchedule(value.split(/\r?\n/)) : undefined;
        const changes = kind === 'import' ? importPacks(value, current) : schedule && { workPackSchedule: schedule };
        if (ctx.session.id !== sessionId) return;
        if (changes) await ctx.store.set('display', { ...current, ...changes });
        await ctx.state.set('packNotice', changes ? kind : `invalid-${kind}`);
      } catch { await failure(); }
    },
    foldButton: Button({ key: 'fold', size: 'sm', icon: 'list', variant: 'plain',
      label: folded ? (zh ? '导航' : 'Menu') : (zh ? '收起' : 'Hide'),
      onPress: () => ctx.state.update('folded', value => !value) }),
    close: async () => { releaseProbe(sessionId); await ctx.ui.close(paneId); }, button,
    save: async change => {
      try {
        const current = preferences(await ctx.store.get('display'));
        await ctx.store.set('display', change(current));
        ctx.ui.invalidate();
      } catch { await failure(); }
    },
    toggle: async value => {
      try {
        await ctx.store.set('quota', value);
        ctx.ui.invalidate();
      } catch { await failure(); }
    },
  });
  return Box({ direction: 'column', children: [content, await next()] });
}

const resourceMonitorUsage = '/resource-monitor [status|report|benchmark|restore]';
const resourceMonitorReportNote = '持久诊断日志未开启：MiniMax 无持久性能日志接口，不显示假日志计数。';
const resourceMonitorBenchmarkText = `resource-monitor benchmark（A/B 性能验收协议；不执行测量）
组别：A 宿主基线（原版运行目录）；B 增强版仅观测（默认，无宿主补丁）。C/D 宿主保护补丁组不适用（MiniMax 版无宿主保护补丁）。
执行：A/B 交替顺序（如 A/B、B/A）各 >=3 次；隐藏窗/被遮挡窗单列，不计入前台结论。
11 个场景：空闲/短会话、面板常开、高频流式输出、后台恢复与多窗口、快速滚动、频繁切换会话、自动补页、侧栏开合、连续输入与 IME、内置浏览器页签活动、千轮级长会话。
指标：记录逐次原始样本，再汇总 P50 / P95 / max。
收益门禁：目标场景 >=3 组对比中 P95 与 max 均改善，且其他场景与既有统计链无回归；证据不足或相反则保持默认关闭。
记录模板（每组一行）：group= scenario= runs= p50= p95= max= hidden_window=(yes/no) notes=
原始样本：run= scenario= raw=[...]`;
const resourceMonitorRestoreText = `resource-monitor restore（只读说明；不读取文件、不调用后端、不修改任何文件/配置）
MiniMax 版未接入 ZCode 外部 lagfix 标记，也未实现宿主保护补丁，无需还原。
本命令不改动任何文件、配置或宿主；如需检查资源请运行 /resource-monitor status 或 report。`;

type ResourceMonitorExtra = { used: number | null; free: number; total: number };
type ResourceMonitorReading = {
  cpu: number | null;
  memory: number | null; memoryUsed: number | null; memoryTotal: number | null;
  disk: number | null; diskFree: number | null; diskTotal: number | null;
  project: number | null; projectFree: number | null; projectTotal: number | null;
  extras: ResourceMonitorExtra[] | null;
  gpu: number | null; uptime: number | null; processCount: number | null;
  batteryPercent: number | null; batteryPlugged: 0 | 1 | null; batteryCharging: 0 | 1 | null;
  diskRead: number | null; diskWrite: number | null; networkRx: number | null; networkTx: number | null;
  pluginCpu: number | null; pluginMemory: number | null; pluginRead: number | null; pluginWrite: number | null;
  quality: 'measured' | 'partial' | 'unavailable' | null; sampledAt: number | null;
};

function resourceMonitorRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function resourceMonitorPercent(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}
function resourceMonitorCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function resourceMonitorBatteryPercent(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 100 ? value : null;
}
function resourceMonitorFlag(value: unknown): 0 | 1 | null {
  return value === 0 || value === 1 ? value : null;
}
function resourceMonitorExtras(value: unknown): ResourceMonitorExtra[] | null {
  if (!Array.isArray(value)) return null;
  const volumes: ResourceMonitorExtra[] = [];
  for (const entry of value) {
    if (!resourceMonitorRecord(entry) ||
        !Object.keys(entry).every(key => key === 'used_percent' || key === 'free_bytes' || key === 'total_bytes')) continue;
    const total = resourceMonitorCount(entry.total_bytes);
    const free = resourceMonitorCount(entry.free_bytes);
    if (total === null || total <= 0 || free === null || free > total) continue;
    let used: number | null = null;
    if (entry.used_percent !== undefined && entry.used_percent !== null) {
      used = resourceMonitorPercent(entry.used_percent);
      if (used === null) continue;
    }
    volumes.push({ used, free, total });
    if (volumes.length >= 6) break;
  }
  return value.length > 0 && volumes.length === 0 ? null : volumes;
}
function resourceMonitorReading(result: unknown, sessionId: string): ResourceMonitorReading | undefined {
  if (!resourceMonitorRecord(result) || !Array.isArray(result.content) || result.content.length !== 1 ||
      (result.isError !== undefined && typeof result.isError !== 'boolean') || result.isError === true) return;
  const block = result.content[0];
  if (!resourceMonitorRecord(block) || block.type !== 'text' || typeof block.text !== 'string' ||
      block.text.length > 262144) return;
  let response: unknown;
  try { response = JSON.parse(block.text); } catch { return; }
  if (!resourceMonitorRecord(response) || response.version !== 1 || response.scope !== 'resources' ||
      response.ok !== true || response.session_id !== sessionId ||
      resourceMonitorCount(response.observed_at_ms) === null) return;
  const data = response.data;
  if (!resourceMonitorRecord(data) || !resourceMonitorRecord(data.resources)) return;
  const raw = data.resources;
  if (raw.local === false) return;
  if (raw.disk_scope !== undefined && raw.disk_scope !== null && raw.disk_scope !== 'system') return;
  if (raw.plugin_scope !== undefined && raw.plugin_scope !== null && raw.plugin_scope !== 'mcp') return;
  const quality = raw.quality === 'measured' || raw.quality === 'partial' || raw.quality === 'unavailable'
    ? raw.quality : null;
  return {
    cpu: resourceMonitorPercent(raw.cpu_percent),
    memory: resourceMonitorPercent(raw.memory_percent), memoryUsed: resourceMonitorCount(raw.memory_used_bytes),
    memoryTotal: resourceMonitorCount(raw.memory_total_bytes),
    disk: resourceMonitorPercent(raw.disk_percent), diskFree: resourceMonitorCount(raw.disk_free_bytes),
    diskTotal: resourceMonitorCount(raw.disk_total_bytes),
    project: resourceMonitorPercent(raw.project_disk_percent),
    projectFree: resourceMonitorCount(raw.project_disk_free_bytes),
    projectTotal: resourceMonitorCount(raw.project_disk_total_bytes),
    extras: resourceMonitorExtras(raw.extra_disk_volumes),
    gpu: resourceMonitorPercent(raw.gpu_percent), uptime: resourceMonitorCount(raw.uptime_seconds),
    processCount: resourceMonitorCount(raw.process_count),
    batteryPercent: resourceMonitorBatteryPercent(raw.battery_percent),
    batteryPlugged: resourceMonitorFlag(raw.battery_plugged),
    batteryCharging: resourceMonitorFlag(raw.battery_charging),
    diskRead: resourceMonitorCount(raw.disk_read_bytes_per_sec),
    diskWrite: resourceMonitorCount(raw.disk_write_bytes_per_sec),
    networkRx: resourceMonitorCount(raw.network_rx_bytes_per_sec),
    networkTx: resourceMonitorCount(raw.network_tx_bytes_per_sec),
    pluginCpu: resourceMonitorPercent(raw.plugin_cpu_percent),
    pluginMemory: resourceMonitorCount(raw.plugin_memory_bytes),
    pluginRead: resourceMonitorCount(raw.plugin_io_read_bytes),
    pluginWrite: resourceMonitorCount(raw.plugin_io_write_bytes),
    quality, sampledAt: resourceMonitorCount(raw.sampled_at_ms),
  };
}
function resourceMonitorPlatform(): string {
  try {
    const owner = (globalThis as { process?: { platform?: unknown } }).process;
    const platform = owner ? owner.platform : undefined;
    return typeof platform === 'string' && /^[a-z0-9_-]{1,32}$/i.test(platform) ? platform : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
function resourceMonitorVersion(value: unknown): string {
  return typeof value === 'string' && /^[0-9A-Za-z][0-9A-Za-z._:+-]{0,95}$/.test(value) ? value : 'unavailable';
}
function resourceMonitorPercentText(value: number | null): string {
  return value === null ? 'unavailable' : `${value}%`;
}
function resourceMonitorBytes(value: number | null): string {
  return value === null ? 'unavailable' : `${value}B`;
}
function resourceMonitorRate(value: number | null): string {
  return value === null ? 'unavailable' : `${value}B/s`;
}
function resourceMonitorCountText(value: number | null): string {
  return value === null ? 'unavailable' : `${value}`;
}
function resourceMonitorSeconds(value: number | null): string {
  return value === null ? 'unavailable' : `${value}s`;
}
function resourceMonitorExtraText(reading: ResourceMonitorReading | undefined, detailed: boolean): string {
  if (!reading || reading.extras === null) return '额外卷 unavailable';
  if (!reading.extras.length) return '额外卷 无';
  return reading.extras.map((item, index) =>
    detailed
      ? `额外卷${index + 1} ${resourceMonitorPercentText(item.used)} 余${resourceMonitorBytes(item.free)}/总${resourceMonitorBytes(item.total)}`
      : `额外卷${index + 1} ${resourceMonitorPercentText(item.used)}`).join('; ');
}
function resourceMonitorBattery(reading: ResourceMonitorReading | undefined): string {
  if (!reading || (reading.batteryPercent === null && reading.batteryPlugged === null && reading.batteryCharging === null)) {
    return 'unavailable';
  }
  const state = reading.batteryCharging === 1 ? '充电中'
    : reading.batteryPlugged === 1 ? '接通电源'
      : reading.batteryPlugged === 0 ? '使用电池' : 'unavailable';
  return `${resourceMonitorPercentText(reading.batteryPercent)} ${state}`;
}
function resourceMonitorStatusText(reading: ResourceMonitorReading | undefined, version: string, platform: string, level: number): string {
  const percent = resourceMonitorPercentText;
  const bytes = resourceMonitorBytes;
  const rate = resourceMonitorRate;
  const details = level < 2;
  const memory = details && (reading?.memoryUsed != null || reading?.memoryTotal != null)
    ? ` 用${bytes(reading?.memoryUsed ?? null)}/总${bytes(reading?.memoryTotal ?? null)}` : '';
  const systemVolume = details && (reading?.diskFree != null || reading?.diskTotal != null)
    ? ` 余${bytes(reading?.diskFree ?? null)}/总${bytes(reading?.diskTotal ?? null)}` : '';
  const projectVolume = details && (reading?.projectFree != null || reading?.projectTotal != null)
    ? ` 余${bytes(reading?.projectFree ?? null)}/总${bytes(reading?.projectTotal ?? null)}` : '';
  const mcp = reading && (reading.pluginCpu !== null || reading.pluginMemory !== null ||
    reading.pluginRead !== null || reading.pluginWrite !== null)
    ? `MCP 进程 CPU ${percent(reading.pluginCpu)} 内存 ${bytes(reading.pluginMemory)} 累计I/O 读${bytes(reading.pluginRead)} 写${bytes(reading.pluginWrite)}`
    : 'MCP 进程 CPU/内存/累计I/O unavailable';
  return [
    `资源监控 ${version}·平台 ${platform}·sample: ${reading ? 'ok' : 'unavailable'}`,
    `quality=${reading?.quality ?? 'unavailable'}·sampled_at_ms=${resourceMonitorCountText(reading?.sampledAt ?? null)}`,
    `CPU ${percent(reading?.cpu ?? null)}·内存 ${percent(reading?.memory ?? null)}${memory}·GPU ${percent(reading?.gpu ?? null)}`,
    `系统卷 ${percent(reading?.disk ?? null)}${systemVolume}·项目卷 ${percent(reading?.project ?? null)}${projectVolume}·${resourceMonitorExtraText(reading, level === 0)}`,
    `运行时间 ${resourceMonitorSeconds(reading?.uptime ?? null)}·进程数 ${resourceMonitorCountText(reading?.processCount ?? null)}·电池 ${resourceMonitorBattery(reading)}`,
    `磁盘 I/O 读${rate(reading?.diskRead ?? null)} 写${rate(reading?.diskWrite ?? null)}·网络 接收${rate(reading?.networkRx ?? null)} 发送${rate(reading?.networkTx ?? null)}`,
    mcp,
    'diag unavailable·resmon-log enabled:false',
  ].join('\n');
}
function resourceMonitorText(action: 'status' | 'report', sample: { ok: boolean; response: unknown },
  version: string, platform: string, sessionId: string): string {
  const reading = sample.ok ? resourceMonitorReading(sample.response, sessionId) : undefined;
  const budget = 500 - resourceMonitorReportNote.length - 1;
  let text = '';
  for (const level of [0, 1, 2]) {
    text = resourceMonitorStatusText(reading, version, platform, level);
    if (text.length <= budget) break;
  }
  if (text.length > budget && version.length > 24) {
    const shortVersion = `${version.slice(0, 21)}…`;
    for (const level of [0, 1, 2]) {
      const candidate = resourceMonitorStatusText(reading, shortVersion, platform, level);
      if (candidate.length <= budget) { text = candidate; break; }
    }
  }
  return action === 'report' ? `${text}\n${resourceMonitorReportNote}` : text;
}
type Observation = { cwd: string } | { sessionId: string; context: unknown } | TurnEvent | ToolEvent;
const scheduled = new Map<string, Disposable>();
const keepTimers = new Map<string, Disposable>();

async function updateMetrics(ctx: ExtensionContext, event: Observation) {
  const sessionId = ctx.session.id;
  if ('sessionId' in event && event.sessionId !== sessionId) return;
  if (supported && sessionId) {
    const keepSession = sessionId;
    const restart = 'cwd' in event;
    const prior = keepTimers.get(keepSession);
    if (!workspaceDrive(ctx.session.root || ctx.session.cwd)) {
      if (restart && prior) { prior.dispose(); keepTimers.delete(keepSession); }
    } else if (!prior || restart) {
      prior?.dispose();
      let timer: Disposable | undefined;
      timer = ctx.clock.every(10 * 60 * 1000, async () => {
        try {
          if (!timer || keepTimers.get(keepSession) !== timer) return;
          const currentId = ctx.session.id;
          if (!currentId || currentId !== keepSession || !workspaceDrive(ctx.session.root || ctx.session.cwd)) return;
          const prefs = preferences(await ctx.store.get('display').catch(() => undefined));
          if (prefs.hoverDelay === 'off' || ctx.session.id !== currentId) return;
          await keepHover({
            sessionId: currentId, currentSession: () => ctx.session.id, now: () => ctx.clock.now(),
            after: (ms, callback) => ctx.clock.after(ms, callback),
            read: () => ctx.state.get('hover'), save: value => ctx.state.set('hover', value),
            invalidate: () => ctx.ui.invalidate(),
            snapshot: async () => nativeMetrics({ sessionId: currentId, prefs,
              usage: await ctx.session.usage().catch(() => undefined), speed: ctx.state.get('speed'),
              turns: ctx.state.get('turns'), tools: ctx.state.get('tools'), model: ctx.session.model }),
            call: (metrics, signal) => queryLocal({ scope: 'hover', session_id: currentId, metrics }, { signal }),
          });
        } catch {
          // Keepalive errors are ignored; the next tick retries.
        }
      });
      keepTimers.set(keepSession, timer);
    }
  }
  if (sessionId && ('context' in event || 'cwd' in event)) {
    const at = ctx.clock.now();
    const context = 'context' in event ? event.context : (await ctx.session.usage().catch(() => undefined))?.context;
    if (ctx.session.id !== sessionId) return;
    if (ctx.state.get('contextSession') !== sessionId) {
      await ctx.state.set('contextHistory', []);
      await ctx.state.set('contextSession', sessionId);
    }
    await ctx.state.update('contextHistory', history => measureContext(history, context, at));
  }
  let activate: (() => Promise<void>) | undefined;
  function scheduleHover(onActivate?: () => Promise<void>) {
    if (!supported || !sessionId || ctx.session.id !== sessionId || scheduled.has(sessionId)) return;
    scheduled.set(sessionId, ctx.clock.after(1000, async () => {
      scheduled.delete(sessionId);
      if (ctx.session.id !== sessionId) return;
      if (onActivate) await onActivate();
      const speed = ctx.state.get('speed');
      if ((speed.sessionId === sessionId && speed.paused) || ctx.state.get('query').pending) return;
      await sampleHover({
        sessionId, currentSession: () => ctx.session.id, now: () => ctx.clock.now(),
        after: (ms, callback) => ctx.clock.after(ms, callback),
        updateSpeed: change => ctx.state.update('speed', change),
        read: () => ctx.state.get('hover'), save: value => ctx.state.set('hover', value),
        snapshot: async () => {
          const prefs = preferences(await ctx.store.get('display').catch(() => undefined));
          if (prefs.hoverDelay === 'off') return {};
          return nativeMetrics({ sessionId, prefs, usage: await ctx.session.usage().catch(() => undefined),
            speed: ctx.state.get('speed'), turns: ctx.state.get('turns'), tools: ctx.state.get('tools'), model: ctx.session.model });
        },
        call: (metrics, signal) => queryLocal({ scope: 'hover', session_id: sessionId, metrics }, { signal }),
      });
    }));
  }
  const automatic = (prefs: ReturnType<typeof preferences>) => {
    const turn = turnKey(ctx.state.get('turns'), sessionId);
    const serial = ctx.state.get('query').serial;
    return { dashboard: prefs.autoStats, turn, costKey: JSON.stringify(dashboardOptions(prefs)),
      current: () => ctx.session.id === sessionId && ctx.state.get('query').serial === serial &&
        !ctx.state.get('query').pending && turnKey(ctx.state.get('turns'), sessionId) === turn,
      invalidate: () => ctx.ui.invalidate() };
  };
  if ('cwd' in event) {
    if (supported && sessionId) resetEnhanceContext(sessionId);
    await ctx.command.register({ name: 'zusage', description: '打开用量、历史统计和设置', argumentHint: '[today|week|models|sessions|tools|git|enhance|settings]' }).catch(() => undefined);
    await ctx.command.register({ name: 'zusage-doctor', description: '检查用量状态栏与会话统计' }).catch(() => undefined);
    if (supported) await ctx.command.register({ name: 'resource-monitor', description: '只读查看本机资源监控状态、报告与验收说明', argumentHint: '[status|report|benchmark|restore]' }).catch(() => undefined);
    const prior = ctx.state.get('probe');
    releaseProbe(prior.sessionId);
    if (ctx.state.get('inspect').task && ctx.state.get('inspect').task?.session !== sessionId) await ctx.state.set('inspect',{...initialInspect});
    if (prior.sessionId!==sessionId || prior.active) await ctx.state.set('probe',{sessionId,samples:[],serial:prior.serial+1,target:0,done:0,active:false,error:''});
    if (ctx.state.get('prices').sessionId!==sessionId) await ctx.state.set('prices',{sessionId,values:[],error:false});
    scheduled.get(sessionId)?.dispose();
    scheduled.delete(sessionId);
    let timer: Disposable | undefined;
    let sceneTimer: Disposable | undefined;
    let prefs = preferences(await ctx.store.get('display').catch(() => undefined));
    const activeAt = ctx.clock.now();
    await ctx.state.set('pal', newPalState(sessionId, activeAt));
    await ctx.state.set('playUntil', 0);
    if (prefs.companion !== 'off' && prefs.palNap) ctx.clock.after(60000, () => {
          if (ctx.session.id === sessionId && ctx.state.get('pal').activeAt === activeAt) ctx.ui.invalidate();
        });
    const scene = () => {
      sceneTimer?.dispose();
      if (ctx.session.id !== sessionId || prefs.companion === 'off' || (!prefs.palDecor && !prefs.palSleep)) return;
      const at = ctx.clock.now();
      const next = new Date(at);
      next.setHours(next.getHours() + 1, 0, 0, 0);
      sceneTimer = ctx.clock.after(Math.max(1000, next.getTime() - at), () => {
        if (ctx.session.id === sessionId) { ctx.ui.invalidate(); scene(); }
      });
    };
    const schedule = () => {
      scene();
      timer?.dispose();
      if (prefs.carousel) timer = ctx.clock.every(Number(prefs.interval) * 1000, () => {
        if (!ctx.state.get('expanded')) ctx.ui.invalidate();
      });
    };
    schedule();
    ctx.store.onDidChange(async change => {
      if (change.key === 'display') {
        const previous = prefs;
        prefs = preferences(change.value);
        if (prefs.companion !== 'off' && (previous.companion === 'off' || (!previous.palNap && prefs.palNap))) {
          const at = ctx.clock.now();
          await ctx.state.update('pal', value => ({
            ...normalizePal(value, selectedPals(prefs.companion, prefs.palIds), ctx.state.get('playUntil') ?? 0), activeAt: at }));
          if (prefs.palNap) ctx.clock.after(60000, () => {
          if (ctx.session.id === sessionId && ctx.state.get('pal').activeAt === at) ctx.ui.invalidate();
        });
        }
        schedule();
        const hover = ctx.state.get('hover');
        if (hover.sessionId === sessionId && ((previous.showContextTips !== prefs.showContextTips && hover.metrics?.context?.breakdown?.length) ||
            (previous.toolOrder !== prefs.toolOrder && hover.metrics?.tools?.groups?.length))) scheduleHover();
        if (previous.carousel !== prefs.carousel || previous.overflow !== prefs.overflow) {
          await ctx.state.set('expanded', false);
        }
      }
      if (change.key === 'display' || change.key === 'quota') ctx.ui.invalidate();
      if (change.key === 'quota' && change.value !== true && ctx.state.get('query').scope === 'quota') {
        cancel(ctx.session.id);
      }
    });
    if (ctx.state.get('query').pending) {
      await ctx.state.update('query', query => ({ ...query, pending: false, serial: query.serial + 1, error: '查询已中断' }));
    }
    if (supported && ctx.state.get('hover').sessionId) await ctx.state.set('hover', { sessionId: '' });
    activate = async () => {
      const speed = ctx.state.get('speed');
      if (prefs.hidden.includes('speed') || (speed.sessionId === sessionId && speed.paused) || ctx.state.get('query').pending) return;
      await sampleSpeed({
        sessionId, auto: automatic(prefs), currentSession: () => ctx.session.id,
        updateSpeed: change => ctx.state.update('speed', change),
        resource: point => ctx.state.update('probe', old => ctx.session.id === sessionId ? addSample(old, sessionId, point) : old),
        now: () => ctx.clock.now(), after: (ms, callback) => ctx.clock.after(ms, callback),
        call: signal => queryLocal(prefs.autoStats ? { scope: 'dashboard', session_id: sessionId, ...dashboardOptions(prefs), ...workspaceDriveArg(ctx.session.root || ctx.session.cwd) }
          : { scope: 'speed', session_id: sessionId }, { signal }),
      });
    };
  } else if ('context' in event) {
    ctx.ui.invalidate();
  } else if ('toolCallId' in event) {
    await ctx.state.update('tools', current => toolCall(current, sessionId, event));
  } else {
    if (supported) observeEnhanceContext(sessionId, event);
    const completed = 'status' in event && ctx.state.get('turns').some(turn => turn.sessionId === sessionId &&
      turn.agentId === null && turn.turnId === event.turnId && turn.status !== 'running');
    await ctx.state.update('turns', turns => observe(turns, sessionId, event));
    if (event.agentId === undefined && event.turnId && !completed && 'status' in event) {
      const at = ctx.clock.now();
      await ctx.state.update('pal', pal => pal.sessionId === sessionId
        ? { ...normalizePal(pal, [], ctx.state.get('playUntil') ?? 0), activeAt: at }
        : newPalState(sessionId, at));
      ctx.clock.after(60000, () => {
          if (ctx.session.id === sessionId && ctx.state.get('pal').activeAt === at) ctx.ui.invalidate();
        });
    }
    if (!supported || event.agentId !== undefined || !event.turnId || completed) return;
    const speed = ctx.state.get('speed');
    if (speed.sessionId === sessionId && speed.paused) return;
    if ('status' in event) {
      scheduled.get(sessionId)?.dispose();
      scheduled.delete(sessionId);
      const prefs = preferences(await ctx.store.get('display').catch(() => undefined));
      if (!prefs.hidden.includes('speed') && !ctx.state.get('query').pending) await sampleSpeed({
        sessionId, auto: automatic(prefs), currentSession: () => ctx.session.id,
        updateSpeed: change => ctx.state.update('speed', change),
        resource: point => ctx.state.update('probe', old => ctx.session.id === sessionId ? addSample(old, sessionId, point) : old),
        now: () => ctx.clock.now(), after: (ms, callback) => ctx.clock.after(ms, callback),
        call: signal => queryLocal(prefs.autoStats ? { scope: 'dashboard', session_id: sessionId, ...dashboardOptions(prefs), ...workspaceDriveArg(ctx.session.root || ctx.session.cwd) }
          : { scope: 'speed', session_id: sessionId }, { signal }),
      });
    }
  }
  scheduleHover(activate);
}

export const register: Register = (on) => {
  on('session.start', updateMetrics);
  on('command.run', { command: 'zusage' }, async (ctx, event) => {
    const scope = event.args.trim().toLowerCase() || 'overview';
    const pages: Record<string, string> = { overview: 'overview', today: 'insights', week: 'insights',
      models: 'insights', sessions: 'insights', tools: 'tools', git: 'git', enhance: 'tools-extra', settings: 'display', context: 'overview' };
    if (!Object.prototype.hasOwnProperty.call(pages, scope)) return { text: '/zusage [today|week|models|sessions|tools|git|enhance|settings|context]' };
    const page = !supported && ['insights', 'git', 'tools-extra'].includes(pages[scope]) ? 'overview' : pages[scope];
    if (page === 'insights') {
      const prefs = preferences(await ctx.store.get('display').catch(() => undefined));
      const inspect = { ...initialInspect, days: scope === 'today' ? 1 : scope === 'week' ? 7 : 30,
        tab: scope === 'models' || scope === 'sessions' ? scope : 'days' } as typeof initialInspect;
      await ctx.state.set('inspect', inspect);
      const sessionId = ctx.session.id;
      if (!ctx.state.get('query').pending && sessionId === event.sessionId) {
        await request({
          sessionId, scope: 'insights', inspect, serial: ctx.state.get('query').serial, currentSession: () => ctx.session.id,
          read: () => ctx.state.get('query'), update: change => ctx.state.update('query', change),
          updateSpeed: change => ctx.state.update('speed', change),
          now: () => ctx.clock.now(), after: (ms, callback) => ctx.clock.after(ms, callback),
          invalidate: () => ctx.ui.invalidate(),
          call: signal => queryLocal({ scope: 'insights', session_id: sessionId, ...insightArgs(inspect), ...(!prefs.showCost ? { show_cost: false } : {}) }, { signal }),
        });
      }
    }
    if (event.sessionId !== ctx.session.id) return;
    releaseProbe(ctx.session.id);
    if (ctx.state.get('probe').active) await ctx.state.update('probe',p=>({...p,active:false,serial:p.serial+1,error:'cancelled'}));
    await ctx.state.set('page', page);
    await ctx.ui.open({ id: paneId, title: '用量详情', focus: true });
    return { text: `MiniMax Code · ${ctx.plugin.version}` };
  });
  on('command.run', { command: 'zusage-doctor' }, async ctx => {
    const usage = await ctx.session.usage().catch(() => undefined);
    const last = ctx.state.get('query');
    const status = last.sessionId !== ctx.session.id ? '未查询' : last.pending ? '查询中' : last.error || '正常';
    return { text: `用量状态栏 ${ctx.plugin.version} · 会话 ${usage ? '正常' : '不可用'} · 上下文 ${usage?.context?.window ?? '—'} · MCP ${supported ? status : '未启用'}` };
  });
  on('command.run', { command: 'resource-monitor' }, async (ctx, event) => {
    const action = event.args.trim().toLowerCase();
    if (!supported || !['status', 'report', 'benchmark', 'restore'].includes(action)) {
      return { text: resourceMonitorUsage };
    }
    if (action === 'benchmark') return { text: resourceMonitorBenchmarkText };
    if (action === 'restore') return { text: resourceMonitorRestoreText };
    const controller = new AbortController();
    let timer: Disposable | undefined;
    let sample: { ok: boolean; response: unknown } = { ok: false, response: undefined };
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = ctx.clock.after(8000, () => {
          controller.abort();
          reject(new Error('timeout'));
        });
      });
      const response: unknown = await Promise.race([
        queryLocal({ scope: 'resources', session_id: ctx.session.id,
          ...workspaceDriveArg(ctx.session.root || ctx.session.cwd) }, { signal: controller.signal }),
        timeout,
      ]);
      sample = { ok: true, response };
    } catch {
      sample = { ok: false, response: undefined };
    } finally {
      timer?.dispose();
    }
    return { text: resourceMonitorText(action as 'status' | 'report', sample,
      resourceMonitorVersion(ctx.plugin.version), resourceMonitorPlatform(), ctx.session.id) };
  });
  on('session.measure', updateMetrics);
  on('turn.start', updateMetrics);
  on('turn.complete', updateMetrics);
  on('tool.call', updateMetrics);
  on('tool.result', updateMetrics);
  on('ui.close', { id: 'minimax-token-usage-detail' }, async (ctx) => {
    cancel(ctx.session.id);
    releaseProbe(ctx.session.id);
    if (ctx.state.get('probe').active) await ctx.state.update('probe',p=>({...p,active:false,serial:p.serial+1,error:'cancelled'}));
    if (ctx.state.get('query').pending) {
      await ctx.state.update('query', query => ({ ...query, pending: false, serial: query.serial + 1, error: '已取消查询' }));
    }
  });
  on('ui.render', { site: 'above-prompt' }, render);
  on('ui.render', { site: 'pane', id: 'minimax-token-usage-detail' }, render);
};
