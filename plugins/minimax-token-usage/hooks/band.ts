import type { RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Svg, Text } from '@minimax/mcode-plugin-extension/ui';
import type { Item, Metric, PalReaction, PalState, Preferences, Snapshot } from './metrics';
import { currentSample, responsePrice, responseSession, responseTiming, sameDay, speedTier, tokens, toolTimes } from './metrics';
import { activePreset, itemName, latest, localTime, metrics, palKinds, visibleMetrics, workPresets, workStatus } from './metrics';

const strokes: Record<Item, string> = {
  speed: 'M13 2 3 14h8l-1 8 11-13h-9Z',
  turn: 'M4 4h16v13H9l-5 4Z M8 8h8M8 12h5',
  session: 'M3 6h13v11H8l-5 4Z M8 3h13v11h-2',
  today: 'M4 5h16v15H4Z M4 10h16M8 3v4M16 3v4M8 14h1M12 14h1M16 14h1',
  project: 'M3 5h7l2 3h9v11H3Z',
  tools: 'M21 6a6 6 0 0 1-7 8l-7 7a3 3 0 0 1-4-4l7-7a6 6 0 0 1 8-7l-4 4 3 3Z',
  git: 'M6 3a2.5 2.5 0 1 1-.1 0 M6 16a2.5 2.5 0 1 1-.1 0 M18 3a2.5 2.5 0 1 1-.1 0 M6 8v8M18 8c0 6-12 2-12 8',
  quota: 'M3 18a10 10 0 1 1 18 0 M12 14l5-6 M12 13a2 2 0 1 1-.1 0',
  context: 'M12 3a9 9 0 1 0 9 9h-9ZM15 3v6h6a9 9 0 0 0-6-6Z',
  cache: 'M4 6c0-5 16-5 16 0S4 11 4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0',
  model: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z',
  all: 'M3 7l9-4 9 4-9 4ZM3 12l9 4 9-4M3 17l9 4 9-4',
  system: 'M3 4h18v14H3ZM8 21h8M12 18v3M6 11h3l2-4 3 8 2-4h2',
};

export function symbol(id: Item, prefs: Preferences, alt = itemName(id, prefs.lang), percent?: number, warning = false) {
  const size = prefs.compactBar || prefs.density === 'compact' ? 12 : 14;
  if (id === 'context' && typeof percent === 'number' && Number.isFinite(percent) && percent >= 0) {
    const fraction = Math.min(percent, 100) / 100;
    const angle = 2 * Math.PI * fraction;
    const full = 'M12 3a9 9 0 0 1 0 18a9 9 0 0 1 0-18';
    const part = fraction >= 1 ? full : `M12 3A9 9 0 ${fraction > .5 ? 1 : 0} 1 ${(12 + 9 * Math.sin(angle)).toFixed(3)} ${(12 - 9 * Math.cos(angle)).toFixed(3)}`;
    const color = warning ? '#e36b45' : '#14ac91';
    return Svg({ key: 'context-ring', width: size, height: size, alt,
      source: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"><path d="${full}" fill="none" stroke="#94969f" stroke-opacity=".4" stroke-width="3.6"/>${fraction ? `<path d="${part}" fill="none" stroke="${color}" stroke-width="3.6" stroke-linecap="round"/>` : ''}</svg>` });
  }
  const color = id === 'speed' ? '#259eea' : '#94969f';
  return Svg({ width: size, height: size, alt,
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"><path d="${strokes[id]}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>` });
}

export const pals = palKinds;
export type Pal = typeof pals[number];
type Mood = 'sleep' | 'working' | 'tool' | 'happy' | 'alert' | 'play' | 'tickle' | 'rest';
export type PalAction = 'left' | 'right' | 'next' | 'auto' | 'target';
export type PalButton = (action: PalAction, compact?: boolean, pet?: Pal) => RenderTree;
const figures: Record<Pal, [string, string, string, string]> = {
  cat: ['#a78bef', 'M2 1h2v2h2v1h4V3h2V1h2v11h-2v2H4v-2H2Z', '#e4d6ff', 'M3 3h1v2H3ZM12 3h1v2h-1ZM5 11h6v2H5Z'],
  bot: ['#4cbbbd', 'M7 1h2v3h4v2h2v6h-2v2H3v-2H1V6h2V4h4Z', '#c9fff1', 'M3 6h10v5H3ZM7 1h2v2H7Z'],
  fox: ['#ef944b', 'M1 1h2v1h2v2h6V2h2V1h2v9h-2v2h-2v1H9v2H7v-2H5v-1H3v-2H1Z', '#ffedcd', 'M2 8h2v2h2v1h4v-1h2V8h2v2h-2v2h-2v1H6v-1H4v-2H2Z'],
  bird: ['#59acf5', 'M4 3h2V1h2v1h2v1h2v2h2v4h2v3h-3v2H3v-2H0V9h2V5h2Z', '#ffe6a9', 'M4 9h8v4H4ZM4 14h3v1H4ZM9 14h3v1H9Z'],
  turtle: ['#48ab79', 'M5 2h6v1h2v2h2v7h-2v3h-2v-2H5v2H3v-3H1V5h2V3h2Z', '#bde68a', 'M5 5h6v1h2v5h-2v1H5v-1H3V6h2Z'],
  whale: ['#378ecf', 'M1 8h1V5h2V3h7v2h2v3h1V6h2v5h-2v2h-3v1H4v-1H2v-2H1Z', '#a8f3fc', 'M2 11h10v2H4v-1H2ZM5 1h1v2H5ZM8 0h2v2H8Z'],
  crab: ['#ea6855', 'M0 4h2v2h1V4h2v3h6V4h2v2h1V4h2v4h-2v5h2v2h-3v-2H3v2H0v-2h2V8H0Z', '#ffcc9f', 'M4 10h8v3H4ZM5 5h2v2H5ZM9 5h2v2H9Z'],
  bee: ['#edaf33', 'M3 3h2v2h6V3h2v2h1v7h-2v2H4v-2H2V5h1Z', '#fff1b7', 'M0 1h4v3H0ZM12 1h4v3h-4ZM3 6h10v4H3ZM5 12h6v1H5Z'],
};
const faces: Record<Mood, string> = {
  tickle: 'M3 6h1v1h1v1h1v1H5v1H4v1H3v-1h1V8H3ZM13 6h-1v1h-1v1h-1v1h1v1h1v1h1v-1h-1V8h1ZM6 10h4v2H9v1H7v-1H6Z',
  rest: 'M4 7h2v2H4ZM10 7h2v2h-2ZM6 10h1v1h2v-1h1v1H9v1H7v-1H6Z',
  sleep: 'M4 9h2v1H4ZM10 9h2v1h-2ZM7 11h2v1H7Z',
  working: 'M4 7h2v3H4ZM10 7h2v3h-2ZM7 11h2v1H7Z',
  tool: 'M3 7h4v1H6v2H4V8H3ZM9 7h4v1h-1v2h-2V8H9ZM7 11h2v1H7Z',
  happy: 'M3 9V8h1V7h2v1h1v1H6V8H4v1ZM9 9V8h1V7h2v1h1v1h-1V8h-2v1ZM7 11h2v1H7Z',
  alert: 'M4 6h2v3H4ZM10 6h2v3h-2ZM6 12v-1h1v-1h2v1h1v1H9v-1H7v1Z',
  play: 'M4 7h2v3H4ZM9 8h4v1H9ZM6 10h4v1H9v1H7v-1H6Z',
};

export function selectedPals(selection: Preferences['companion'], custom: readonly Pal[] = []): readonly Pal[] {
  if (selection === 'custom') return custom;
  if (selection === 'all') return pals;
  if (selection === 'team') return pals.slice(0, 5);
  if (selection === 'quad') return pals.slice(0, 4);
  if (selection === 'pair') return pals.slice(0, 2);
  return selection === 'off' ? [] : [selection];
}

const palIds = pals as readonly string[];
const blankReaction = (): PalReaction => ({ taps: 0, tappedAt: 0, right: false, playUntil: 0 });
const finite = (value: unknown, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
function readReaction(value: unknown): PalReaction | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const taps = finite(raw.taps);
  return { taps: taps > 0 ? Math.floor(taps) : 0, tappedAt: finite(raw.tappedAt),
    right: raw.right === true, playUntil: finite(raw.playUntil) };
}
function freshPets(): Record<Pal, PalReaction> {
  const pets = {} as Record<Pal, PalReaction>;
  for (const pet of pals) pets[pet] = blankReaction();
  return pets;
}
export function newPalState(sessionId: string, activeAt: number): PalState {
  return { sessionId, activeAt, tappedAt: 0, taps: 0, right: false, decorAt: -1, decor: 0, target: '', pets: freshPets() };
}
export function activePalTarget(friends: readonly Pal[], target?: unknown): Pal | '' {
  if (!friends.length) return '';
  return typeof target === 'string' && (friends as readonly string[]).includes(target) ? target as Pal : friends[0];
}
export function normalizePal(value: unknown, selected: readonly Pal[] = [], legacyPlayUntil = 0): PalState {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const sessionId = typeof source.sessionId === 'string' ? source.sessionId : '';
  const target = typeof source.target === 'string' && palIds.includes(source.target) ? source.target as Pal : '';
  const rawPets = source.pets;
  const hasPets = Boolean(rawPets && typeof rawPets === 'object' && !Array.isArray(rawPets));
  const pets = freshPets();
  if (hasPets) {
    const map = rawPets as Record<string, unknown>;
    for (const pet of pals) pets[pet] = readReaction(map[pet]) ?? blankReaction();
  } else {
    // Old shared pal state: keep its taps and direction on the default/current target.
    const legacyPet = target && (selected.length === 0 || selected.includes(target)) ? target : (selected[0] ?? pals[0]);
    pets[legacyPet] = { taps: Math.max(0, Math.floor(finite(source.taps))), tappedAt: finite(source.tappedAt),
      right: source.right === true, playUntil: Math.max(0, finite(legacyPlayUntil)) };
  }
  const focus = activePalTarget(selected, target) || target || pals[0];
  const mirror = pets[focus] ?? blankReaction();
  return {
    sessionId, activeAt: finite(source.activeAt), taps: mirror.taps, tappedAt: mirror.tappedAt, right: mirror.right,
    decorAt: finite(source.decorAt, -1), decor: Math.max(0, Math.floor(finite(source.decor))), target, pets,
  };
}
function snapshotPal(snapshot: Snapshot): PalState | undefined {
  if (!snapshot.pal || snapshot.pal.sessionId !== snapshot.sessionId) return undefined;
  const friends = selectedPals(snapshot.prefs.companion, snapshot.prefs.palIds);
  return normalizePal(snapshot.pal, friends, snapshot.playUntil ?? 0);
}
export function palReaction(snapshot: Snapshot, pet?: Pal): PalReaction {
  const pal = snapshotPal(snapshot);
  if (!pal) return blankReaction();
  const friends = selectedPals(snapshot.prefs.companion, snapshot.prefs.palIds);
  const focus = pet ?? (activePalTarget(friends, pal.target) || pal.target || pals[0]);
  return pal.pets[focus] ?? blankReaction();
}
export function palRight(snapshot: Snapshot, pet: Pal): boolean {
  return palReaction(snapshot, pet).right;
}

export function palMood(snapshot: Snapshot, pet?: Pal): Mood {
  const { now, prefs, turns, sessionId, tools } = snapshot;
  const pal = snapshotPal(snapshot);
  let plays = false;
  let taps = 0;
  if (pal) {
    const friends = selectedPals(prefs.companion, prefs.palIds);
    const focus = pet ?? (activePalTarget(friends, pal.target) || pal.target || pals[0]);
    const active = pal.pets[focus] ?? blankReaction();
    plays = active.playUntil > 0 && now < active.playUntil;
    taps = active.taps;
  } else if (snapshot.playUntil && now < snapshot.playUntil && !snapshot.pal) {
    plays = true;
  }
  if (plays) return taps >= 4 ? 'tickle' : 'play';
  const hour = new Date(now).getHours();
  const quiet = hour >= 23 || hour < 6;
  if (prefs.palSleep && quiet) return 'sleep';
  const turn = latest(turns, sessionId);
  if (prefs.palNap && turn?.status !== 'running' && pal && now >= pal.activeAt + 60000) return 'sleep';
  if (!turn) return pal ? 'rest' : 'sleep';
  if (turn.status === 'error') return 'alert';
  if (turn.status === 'completed') return 'happy';
  if (turn.status !== 'running') return 'sleep';
  const pending = !prefs.hidden.includes('tools') && tools?.sessionId === sessionId && tools.recent.some(key =>
    key.startsWith(JSON.stringify([turn.turnId, null]).slice(0, -1) + ',') && !tools.finished?.includes(key));
  return pending ? 'tool' : 'working';
}

export function companion(pet: Pal, mood: Mood, size: number, right = false) {
  const [fill, shape, accent, detail] = figures[pet];
  const face = mood === 'play' && right ? 'M3 8h4v1H3ZM10 7h2v3h-2ZM6 10h4v1H9v1H7v-1H6Z' : faces[mood];
  const extra = mood === 'tickle' ? '<path fill="#ff5380" d="M5 1h2v1h2V1h2v3h-1v1H9v1H7V5H6V4H5Z"/>' :
    mood === 'sleep' ? '<path fill="#78baff" d="M11 0h5v2h-1v1h-1v1h2v1h-5V4h1V3h1V2h1V1h-3Z"/>' : '';
  const blush = mood === 'play' || mood === 'tickle' ? '<path fill="#ff798b" d="M3 10h2v1H3ZM11 10h2v1h-2Z"/>' : '';
  return Svg({ key: `pal-${pet}`, width: size, height: size, alt: pet,
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" shape-rendering="crispEdges"><path fill="${fill}" d="${shape}"/><path fill="${accent}" d="${detail}"/><path fill="#252641" d="${face}"/>${blush}${extra}</svg>` });
}

const decorations: [number, string, string, string, string, string, string][] = [
  [0, '弯月', 'Moon', '#90a5ef', 'M5 2h6v2H8v3h2v3h4v2h-2v2H5v-2H3v-2H2V6h1V4h2Z', '#ffe598', 'M12 3h1v1h1v1h-1v1h-1V5h-1V4h1Z'],
  [4, '晨星', 'Morning star', '#d18afe', 'M7 1h2v4h2v2h4v2h-4v2H9v4H7v-4H5V9H1V7h4V5h2Z', '#fff1ad', 'M7 6h2v4H7Z'],
  [6, '日出', 'Sunrise', '#ffac45', 'M2 10h1V7h2V5h6v2h2v3h1v2H2ZM7 1h2v2H7Z', '#e46969', 'M0 12h16v1H0ZM4 14h8v1H4Z'],
  [8, '早餐', 'Breakfast', '#eb9f55', 'M2 3h12v2h1v4h-2v5H3V9H1V5h1Z', '#fff4b8', 'M4 5h8v7H4Z'],
  [10, '新芽', 'Sprout', '#52bd84', 'M1 3h5v2h2v3H4V7H2V6H1ZM9 3h2V2h4v4h-2v1h-3v2H9v3H7V7h2Z', '#e18459', 'M4 10h8v3h-1v2H5v-2H4Z'],
  [12, '正午', 'Noon', '#ffb13a', 'M5 4h6v1h1v6h-1v1H5v-1H4V5h1ZM7 0h2v3H7ZM7 13h2v3H7ZM0 7h3v2H0ZM13 7h3v2h-3Z', '#fff895', 'M6 6h4v4H6Z'],
  [14, '咖啡', 'Coffee', '#d18860', 'M1 6h13v1h1v4h-3v2H3v-1H1ZM12 8v2h2V8Z', '#9dd9f0', 'M4 1h1v3H4ZM8 2h1v3H8ZM1 14h13v1H1Z'],
  [16, '风筝', 'Kite', '#f3869c', 'M6 1h3v2h2v2h2v2h-2v2H9v2H7V9H5V7H3V5h2V3h1Z', '#ffda64', 'M7 1h2v10H7v2H5v2H3v-2h2v-2h2Z'],
  [18, '晚霞', 'Sunset', '#ec7860', 'M3 11V8h2V6h6v2h2v3ZM1 12h14v1H1Z', '#ae90ee', 'M2 4h3V3h4v2H2ZM4 14h8v1H4Z'],
  [20, '灯塔', 'Beacon', '#f07661', 'M6 3h4v2h1v4h-1v3h2v2H4v-2h2V9H5V5h1Z', '#ffd35c', 'M1 5h3v3H1ZM6 5h4v3H6ZM12 5h3v3h-3Z'],
  [22, '星夜', 'Starry night', '#779eeb', 'M1 12h2v-2h2V8h2v2h2v2h2V9h2v3h2v2H1Z', '#fff287', 'M9 1h2v2h2v2h-2v2h-2V5H7V3h2ZM3 4h2v2H3Z'],
];

export function decorIndex(now: number, pal?: Snapshot['pal']) {
  const date = new Date(now);
  const start = new Date(now).setMinutes(0, 0, 0);
  if (pal && pal.decorAt >= start && pal.decorAt <= now && pal.decor >= 0) return pal.decor % decorations.length;
  return decorations.filter(([hour]) => hour <= date.getHours()).length - 1;
}

export function ornament(snapshot: Snapshot, size: number) {
  const { now, pal, sessionId } = snapshot;
  const [, zh, en, fill, body, highlight, details] = decorations[decorIndex(now, pal?.sessionId === sessionId ? pal : undefined)];
  return Svg({ key: 'day-decoration', width: size, height: size, alt: snapshot.prefs.lang === 'zh' ? zh : en,
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" shape-rendering="crispEdges"><path fill="${fill}" d="${body}"/><path fill="${highlight}" d="${details}"/></svg>` });
}

function palBar(snapshot: Snapshot, action?: PalButton) {
  const { prefs } = snapshot;
  const friends = selectedPals(prefs.companion, prefs.palIds);
  if (!friends.length) return;
  const multiple = friends.length > 1;
  const target = activePalTarget(friends, snapshotPal(snapshot)?.target);
  const size = prefs.palSize === 'large' ? 26 : prefs.palSize === 'small' ? 14 : 19;
  const stack = multiple && prefs.palLayout === 'stack';
  const draw = (pet: Pal) => companion(pet, palMood(snapshot, pet), stack ? Math.ceil(size / 2) : size, palRight(snapshot, pet));
  const framed = (pet: Pal, node: RenderTree) => multiple && pet === target
    ? Box({ key: `pal-focus-${pet}`, direction: 'row', align: 'center', border: true, radius: 'sm', children: [node] }) : node;
  const icons = stack ? friends.filter((_, index) => index % 2 === 0).map((pet, index) => {
    const next = friends[index * 2 + 1];
    return Box({ key: `tower-${pet}`, direction: 'column', children: [framed(pet, draw(pet)), next && framed(next, draw(next))] });
  }) : friends.map(pet => framed(pet, draw(pet)));
  return Box({ key: 'companions', shrink: false, direction: 'row', align: 'center', gap: '1', children: [
    multiple && action?.('target', true),
    action?.('left', true), ...icons, action?.('right', true),
    prefs.palDecor && ornament(snapshot, size), prefs.palDecor && action?.('next', true),
  ] });
}

type Details = (id: Item, label?: string) => RenderTree;

function reading(metric: Metric, prefs: Preferences, details?: Details) {
  const { id, value, suffix, hoverId } = metric;
  const original = prefs.barLayout === 'zcode';
  const compactCount = prefs.compactBar && !original && prefs.density !== 'detail' && ['turn', 'session', 'today', 'project', 'all'].includes(id);
  const showSuffix = Boolean(suffix) && (id === 'speed' || original || (prefs.style !== 'mini' && !compactCount));
  const name = id === 'speed' && prefs.lang === 'en' ? 'Generation speed' : itemName(id, prefs.lang);
  const delay = prefs.hoverDelay === '500' || prefs.hoverDelay === 'off' ? '' : `@${prefs.hoverDelay}`;
  const alert = id !== 'system' || metric.stale ? '' : metric.warning ? '!c' : metric.caution ? '!w' : '';
  const marker = prefs.hoverDelay !== 'off' && hoverId && /^[0-9a-f]{8}$/.test(hoverId)
    ? `${name} · ${prefs.lang === 'zh' ? '用量状态栏' : 'Usage bar'} #${hoverId}${delay}${alert}${showSuffix && id !== 'speed' ? '+' : ''}` : undefined;
  const small = prefs.compactBar || prefs.style === 'mini' || prefs.density === 'compact';
  const named = prefs.density === 'detail' || (prefs.carousel && id !== 'speed') || ['cache', 'context', 'quota'].includes(id);
  const title = id === 'quota' && prefs.quotaMode === 'remaining' ? (prefs.lang === 'zh' ? '套餐剩余' : 'Plan left') : itemName(id, prefs.lang);
  const text = named ? `${title} ${value}` : value;
  const clickOnly = prefs.hoverDelay === 'off' && details;
  const face = Box({ key: id, direction: 'row', align: 'center', gap: '1', shrink: false, children: [
    symbol(id, prefs, marker, metric.percent, metric.warning),
    clickOnly ? details(id, text) : Text({ size: small ? 'xs' : 'sm', weight: 'semibold', tabular: true,
      tone: metric.stale ? 'tertiary' : metric.warning ? 'danger' : metric.caution ? 'warning' : id === 'speed' ? '#259eea' : id === 'quota' ? 'warning' : 'primary',
      children: text }),
    showSuffix && Text({ size: small ? 'xs' : 'sm',
      tabular: true, tone: 'secondary', children: id === 'speed' && prefs.compactBar ? 't/s' : suffix }),
  ] });
  // Keep the named image and its adjacent text intact for Windows accessibility hit testing.
  return details && !clickOnly ? Box({ key: `action-${id}`, direction: 'row', align: 'center', shrink: false,
    children: [face, details(id)] }) : face;
}

function divider(thin = false) {
  return Text({ size: 'xs', tone: 'tertiary', children: thin ? '|' : '│' });
}

function readings(values: Metric[], prefs: Preferences, details?: Details, tight = false) {
  const pill = prefs.style === 'pill';
  // Keep both separators and the stale-data caption on a six-item ZCode row.
  const gap = tight ? undefined : prefs.compactBar || prefs.style === 'mini' || prefs.density === 'compact' ? '1' : prefs.density === 'detail' ? '3' : '2';
  const groups: Metric[][] = [];
  for (const value of values) {
    const previous = groups[groups.length - 1];
    if (pill && prefs.mergeSpeed && previous?.length === 1 && previous[0].id === 'speed') previous.push(value);
    else groups.push([value]);
  }
  return groups.map((group, index) => Box({ key: `cell-${group[0].id}`, direction: 'row', shrink: false,
    align: 'center', gap, children: [
      !pill && (!prefs.compactBar || prefs.barLayout === 'zcode') && prefs.separators && index > 0 && divider(prefs.compactBar),
      Box({ direction: 'row', shrink: false, align: 'center', gap: '1',
        ...(pill ? { radius: 'full' as const, border: true, paddingX: prefs.compactBar ? '1' as const : '2' as const, paddingY: '1' as const } : {}),
        children: [reading(group[0], prefs, details), group.length > 1 && divider(), group[1] && reading(group[1], prefs, details)] }),
    ] }));
}

export function lastResponse(snapshot: Snapshot) {
  const { prefs, sessionId, turns, now } = snapshot;
  if (!prefs.showResponse || prefs.hidden.includes('speed')) return;
  const main = latest(turns, sessionId);
  const sample = currentSample(snapshot);
  if (!main || main.status !== 'completed' || !sample || sample.turnId !== main.turnId || !sameDay(sample.at, now) ||
      (main.startedAt !== null && sample.at < main.startedAt) || !Number.isFinite(sample.rate) || sample.rate <= 0) return;
  const zh = prefs.lang === 'zh';
  const output = sample.performance?.output_tokens;
  const decode = sample.performance?.decode_ms;
  const fields = [zh ? '最近响应' : 'Last response', `${sample.rate.toFixed(1)} token/s`];
  if (output != null) fields.push(`${tokens(output, prefs.unit)} tokens`);
  if (decode != null) fields.push(`${zh ? '解码' : 'Decode'} ${(decode / 1000).toFixed(2)} s`);
  if (main.durationMs !== null) fields.push(`${zh ? '整轮' : 'Turn'} ${(main.durationMs / 1000).toFixed(2)} s`);
  const details = sample.performance;
  if (details?.model && !prefs.hidden.includes('model')) fields.push(details.model);
  if (main.characters !== undefined) fields.push(`${main.characters} ${zh ? '字符' : 'characters'}`);
  if (details?.duration_ms != null) fields.push(`${zh ? '请求' : 'Request'} ${(details.duration_ms / 1000).toFixed(2)} s`);
  const board = snapshot.query.sessionId === sessionId ? snapshot.query.dashboard : undefined;
  if (board?.turnId === main.turnId && board.turn?.peakTps) fields.push(`${zh ? '轮内峰值' : 'Turn peak'} ${board.turn.peakTps.toFixed(1)} token/s`);
  const timing = toolTimes(snapshot.tools, main);
  if (timing.timed && !prefs.hidden.includes('tools')) fields.push(`${zh ? '近期工具累计' : 'Recent tool sum'} ${timing.milliseconds} ms (${timing.timed})`);
  if (details?.thinking_duration_ms != null) fields.push(`${zh ? '思考' : 'Thinking'} ${details.thinking_duration_ms} ms ${zh ? '（可能重叠）' : '(may overlap)'}`);
  const price = responsePrice(prefs, details?.costUsd, details?.estimateUsd);
  if (price) fields.push(price);
  const tier = speedTier(sample.rate);
  if (tier) fields.push(`${zh ? '速度档' : 'Speed tier'} ${tier[prefs.lang]}`);
  const turn = responseTiming(snapshot)?.timing;
  if (turn?.rate && !prefs.hidden.includes('turn')) {
    const coverage = prefs.showCounts ? ` (${turn.samples}/${turn.rows})` : '';
    fields.push(`${zh ? '轮均速' : 'Turn mean'} ${turn.rate.toFixed(1)} token/s${coverage}`);
  }
  const session = responseSession(snapshot, main, sample);
  if (session) {
    const counted = prefs.showCounts ? (zh ? `（${session.samples} 个样本）` : ` (${session.samples} ${session.samples === 1 ? 'sample' : 'samples'})`) : '';
    fields.push(`${zh ? '会话加权均速' : 'Session weighted avg'} ${session.mean.toFixed(1)} token/s${counted}`,
      `${zh ? '会话累计输出' : 'Session output'} ${tokens(session.output, prefs.unit)} tokens`);
  }
  return Box({ key: 'last-response', direction: 'row', scrollX: true, children: [
    Text({ size: 'xs', tabular: true, tone: 'secondary', children: fields.join(' · ') }),
  ] });
}

export function band(snapshot: Snapshot, expanded: boolean, actions: {
  palButton?: PalButton;
  details?: Details; enhance?: RenderTree; refresh: RenderTree; toggle: RenderTree; detail: RenderTree; settings: RenderTree;
}) {
  const { prefs, sessionId, query, turns, now } = snapshot;
  const compact = !!actions.details && !expanded && prefs.barLayout !== 'classic';
  // Preserve saved order, limits and carousel. Extra items remain accessible via More.
  const layout: Preferences = compact ? prefs : { ...prefs, compactBar: false, barLayout: 'classic' };
  const all = metrics({ ...snapshot, prefs: layout });
  const visible = visibleMetrics(all, layout, now, expanded);
  const data = compact ? visible.slice(0, 6) : visible;
  const zh = prefs.lang === 'zh';
  const current = Boolean(sessionId) && query.sessionId === sessionId;
  const snapshotAt = current && query.dashboardSnapshot ? query.dashboardAt : undefined;
  const error = current && query.scope === 'dashboard' && query.error;
  const theme = prefs.workMode === 'packs' && workPresets[activePreset(prefs, now)][2];
  const phrase = !expanded && workStatus(snapshot);
  const revealDetails = !!actions.details && !!data.length && !prefs.showItemDetails && prefs.hoverDelay !== 'off';
  const details = expanded || !revealDetails ? actions.details : undefined;
  const projectMark = prefs.showProjectIcon && snapshot.projectIcon && !prefs.hidden.includes('project') &&
    Text({ key: 'project-mark', size: 'sm', weight: 'semibold', tone: 'accent', children: snapshot.projectIcon });
  const friends = palBar(snapshot, actions.palButton);
  const status = error ? Text({ size: 'xs', tone: 'warning', children: zh ? '刷新失败' : 'Failed' })
    : snapshotAt !== undefined && Text({ key: 'snapshot-time', size: 'xs', tone: 'tertiary', tabular: true,
        children: compact ? (zh ? '快照' : 'Saved') : `${zh ? '快照' : 'Snapshot'} ${localTime(snapshotAt)}` });
  const stamp = status && Box({ key: 'clock-group', direction: 'row', shrink: false, children: status });
  return Box({ key: 'usage-band', direction: 'row', align: 'center', gap: '1', width: '100%', children: [
    // The desktop renderer maps grow to flex: 1 1 0%. Apply it only to the scroll viewport.
    // Space-between distributes surplus after measuring each non-shrinking group at its intrinsic width.
    Box({ key: 'metrics', grow: true, shrink: true, scrollX: true, direction: 'row', align: 'center',
      justify: prefs.align === 'even' ? 'between' : 'start', gap: prefs.density === 'detail' ? '2' : '1', children: [
        prefs.align === 'right' && Box({ grow: true }),
        compact && stamp, !compact && projectMark, !compact && friends,
        ...readings(data, layout, details, compact && !!stamp && prefs.barLayout === 'zcode'),
        phrase && Box({ direction: 'row', align: 'center', gap: '1', shrink: false,
          ...(prefs.phraseStyle === 'chip' ? { radius: 'full' as const, paddingX: '2' as const, paddingY: '1' as const, background: theme || '#259eea20' as const } : {}),
          children: [prefs.phraseStyle === 'signal' && Text({ size: 'xs', tone: 'success', children: '●' }),
            Text({ key: 'work-status', size: 'sm', tone: 'accent', tabular: true, children: phrase })] }),
        !compact && stamp,
        compact && projectMark, compact && friends,
      ] }),
    Box({ key: 'actions', direction: 'row', align: 'center', shrink: false, children: [
      (expanded || compact || revealDetails || all.length > data.length) && actions.toggle,
      !compact && actions.refresh, !compact && actions.detail, !compact && prefs.showEnhance && actions.enhance, actions.settings,
    ] }),
  ] });
}
