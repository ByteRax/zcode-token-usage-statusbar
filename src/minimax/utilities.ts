import type { ExtensionContext, RenderTree, SessionUsage } from '@minimax/mcode-plugin-extension';
import { Box, Button, Code, Input, Svg, Switch, Text } from '@minimax/mcode-plugin-extension/ui';
import { historyModels } from './insights';
import { buildEnhanceContext, enhanceContextDraftResult, enhanceContextNote, formatEnhanceContext,
  normalizeEnhanceContext, projectKey, projectIcon, validEnhanceContextMeta } from './metrics';
import type { EnhanceContextMeta, EnhanceContextPolicy, EnhanceContextResult } from './metrics';
import { projectIcons, projectLucideGlyphSource, projectLucideIcons } from './shared';
import type { Query } from './state';

const styles = {
  polish: ['润色', 'Polish', 'Improve clarity and fluency without changing the structure unnecessarily.'],
  concise: ['精简', 'Concise', 'Remove repetition and filler. Keep every requirement and constraint.'],
  structured: ['分步骤', 'Structured', 'Organize the draft into a goal, constraints and requested steps. Omit sections with no supporting information.'],
  coding: ['编程任务', 'Coding task', 'Separate the requested code changes, existing context and verification criteria. Do not invent files, tooling or acceptance criteria.'],
} as const;
type Style = keyof typeof styles;
type Revision = { before: string; after: string; model: string; style: Style; ms: number; tokens: number | null;
  shortened: boolean; at: number; context?: EnhanceContextMeta };
type ContextRequest = { controller: AbortController; revision: number; policy: EnhanceContextPolicy };
type ToolSession = {
  search: string; selected?: Revision; copy?: 'before' | 'after'; generation: number;
  models: string; alternate: string; style: Style; busy: boolean;
  contextNote?: string; contextRevision: number; contextRequest?: ContextRequest;
};
// UI state is per session; enhancement history is shared by all sessions and workspaces.
const sessions = new Map<string, ToolSession>();
let historyItems: Revision[] = [];
let historyLoaded = false;
let historyLoading: Promise<void> | null = null;
let historyToken = 0;
let persistEnabled = false;
const historyLimit = 100;
const historyDays = 30;
const historyTtl = historyDays * 24 * 3600 * 1000;
const persistFlagKey = 'enhanceHistorySave';
const contextPolicyKey = 'enhance-context';
const globalHistoryKey = 'enhance-history-global';
const legacyHistoryKey = /^enhance-history-[0-9a-f]{16}$/;
const maxStoredHistoryLength = 4 * 1024 * 1024;
const storedHistoryFields = ['before', 'after', 'model', 'style', 'ms', 'tokens', 'shortened', 'at'] as const;
const storedHistoryFieldSet = new Set<string>(storedHistoryFields);
const forbiddenControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
function sessionFor(key: string): ToolSession {
  const saved = sessions.get(key);
  if (saved) {
    sessions.delete(key);
    sessions.set(key, saved);
    return saved;
  }
  const session: ToolSession = { search: '', generation: 0, models: '', alternate: '', style: 'polish', busy: false,
    contextRevision: 0 };
  if (sessions.size >= 8) {
    const idle = [...sessions].find(([, value]) => !value.busy);
    if (idle) sessions.delete(idle[0]);
  }
  sessions.set(key, session);
  return session;
}
function trimHistory(session: ToolSession, now: number) {
  const cutoff = now - historyTtl;
  const kept = historyItems
    .filter(item => item.at >= cutoff)
    .sort((left, right) => right.at - left.at)
    .slice(0, historyLimit);
  if (kept.length !== historyItems.length || kept.some((item, index) => item !== historyItems[index])) {
    historyItems = kept;
  }
  if (session.selected && !historyItems.includes(session.selected)) {
    session.selected = undefined;
    session.copy = undefined;
  }
  if (!historyItems.length) session.search = '';
}

type IconTab = 'emoji' | 'lucide';
type IconQuery = { term: string; page: number };
type IconSearch = { tab: IconTab; emoji: IconQuery; lucide: IconQuery };
const iconSearches = new Map<string, IconSearch>();
function defaultIconSearch(): IconSearch {
  return { tab: 'emoji', emoji: { term: '', page: 0 }, lucide: { term: '', page: 0 } };
}

function qualified(model: string) {
  return model.length <= 128 && /^[A-Za-z0-9_.~:-]+(?:\/[A-Za-z0-9_.~:-]+)+$/.test(model);
}

function storedText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !forbiddenControls.test(value);
}

function recordFields(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function storedRevision(value: unknown): Revision | undefined {
  if (!recordFields(value)) return;
  const keys = Object.keys(value);
  const withContext = keys.includes('context');
  if (keys.length !== (withContext ? 9 : 8) ||
      keys.some(key => key !== 'context' && !storedHistoryFieldSet.has(key)) ||
      !storedHistoryFields.every(key => Object.prototype.hasOwnProperty.call(value, key))) return;
  const { before, after, model, style, ms, tokens, shortened, at } = value;
  if (!storedText(before, 4096) || !storedText(after, 8192)) return;
  if (typeof model !== 'string' || !qualified(model)) return;
  if (style !== 'polish' && style !== 'concise' && style !== 'structured' && style !== 'coding') return;
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 2 ** 53) return;
  if (tokens !== null && (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0)) return;
  if (typeof shortened !== 'boolean') return;
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 8.64e15) return;
  const result: Revision = { before, after, model, style, ms, tokens, shortened, at };
  if (withContext) {
    const context = validEnhanceContextMeta(value.context);
    if (context) result.context = context;
  }
  return result;
}

function revisionIdentity(item: Revision) {
  const context = item.context ? [item.context.mode, item.context.state, item.context.requestedTurns,
    item.context.actualTurns, item.context.messageCount, item.context.contextChars, item.context.truncated] : null;
  return JSON.stringify([item.before, item.after, item.model, item.style, item.ms, item.tokens,
    item.shortened, item.at, context]);
}

function persistentHistory(history: Revision[]): Revision[] {
  return history.flatMap(item => {
    const source: Record<string, unknown> = { before: item.before, after: item.after, model: item.model,
      style: item.style, ms: item.ms, tokens: item.tokens, shortened: item.shortened, at: item.at };
    if (item.context) source.context = item.context;
    const clean = storedRevision(source);
    return clean ? [clean] : [];
  });
}

function mergeHistory(current: Revision[], loaded: Revision[], now: number): Revision[] {
  const cutoff = now - historyTtl;
  const seen = new Set<string>();
  const kept: Revision[] = [];
  for (const item of [...current, ...loaded]) {
    if (item.at < cutoff) continue;
    const identity = revisionIdentity(item);
    if (seen.has(identity)) continue;
    seen.add(identity);
    kept.push(item);
  }
  return kept.sort((left, right) => right.at - left.at).slice(0, historyLimit);
}

function parseStoredHistory(raw: unknown, now: number): Revision[] {
  if (typeof raw !== 'string' || raw.length > maxStoredHistoryLength) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const cutoff = now - historyTtl;
  const seen = new Set<string>();
  const kept: Revision[] = [];
  for (const entry of parsed) {
    const item = storedRevision(entry);
    if (!item || item.at < cutoff) continue;
    const identity = revisionIdentity(item);
    if (seen.has(identity)) continue;
    seen.add(identity);
    kept.push(item);
  }
  return kept.sort((left, right) => right.at - left.at).slice(0, historyLimit);
}

type Actions = {
  id: string; root?: string; model: string; usage?: SessionUsage; active: () => boolean; now: () => number;
  query: Query; version: string; modelButton: RenderTree; currentModel: () => string;
  invalidate: () => void; toast: (message: string) => Promise<void>;
  get: ExtensionContext['store']['get']; set: ExtensionContext['store']['set']; remove: ExtensionContext['store']['delete'];
  keys: () => Promise<string[]>;
  read: ExtensionContext['prompt']['read']; fill: ExtensionContext['prompt']['fill']; complete: ExtensionContext['model']['complete'];
  enhanceContext?: (sessionId: string, policy: EnhanceContextPolicy) => EnhanceContextResult;
};

export async function utilities(actions: Actions, zh: boolean): Promise<RenderTree> {
  const { id, root, usage } = actions;
  const key = JSON.stringify([id, root ?? '']);
  const session = sessionFor(key);
  const active = () => !!id && actions.active() && sessions.get(key) === session;
  const style = session.style;
  const alternate = session.alternate;
  const label = (cn: string, en: string) => zh ? cn : en;
  const text = (children: string) => Text({ children, size: 'sm' });
  const notify = async (message: string) => { if (active()) await actions.toast(message); };
  const safeRead = async (name: string): Promise<unknown> => {
    try { return await actions.get(name); } catch { return undefined; }
  };
  const safeKeys = async (): Promise<string[]> => {
    try {
      if (typeof actions.keys !== 'function') return [];
      const keys = await actions.keys();
      return Array.isArray(keys) ? keys.filter((name): name is string => typeof name === 'string') : [];
    } catch { return []; }
  };
  const legacyKeysOf = (keys: string[]) => [...new Set(keys.filter(name => name !== globalHistoryKey && legacyHistoryKey.test(name)))];
  const safeSet = async (name: string, value: boolean | string): Promise<boolean> => {
    try { await actions.set(name, value); return true; } catch { return false; }
  };
  const safeRemove = async (name: string): Promise<void> => {
    try { await actions.remove(name); } catch { /* Store errors never block the tools page. */ }
  };
  const writeHistory = async (items: Revision[]): Promise<boolean> => {
    if (!persistEnabled) return false;
    let value: string;
    try { value = JSON.stringify(persistentHistory(items)); } catch { return false; }
    return safeSet(globalHistoryKey, value);
  };
  const loadHistory = (writeBack: boolean): Promise<void> => {
    if (historyLoading) return historyLoading;
    const token = ++historyToken;
    const task = (async () => {
      try {
        const now = actions.now();
        const rawGlobal = await safeRead(globalHistoryKey);
        const oldKeys = legacyKeysOf(await safeKeys());
        const loadedFromStorage = parseStoredHistory(rawGlobal, now);
        const processedOld: string[] = [];
        for (const oldKey of oldKeys) {
          let raw: unknown;
          let readable = true;
          try { raw = await actions.get(oldKey); } catch { readable = false; }
          if (!readable) continue;
          processedOld.push(oldKey);
          loadedFromStorage.push(...parseStoredHistory(raw, now));
        }
        if (token !== historyToken || !persistEnabled) return;
        const merged = mergeHistory(historyItems, loadedFromStorage, now);
        const migrate = processedOld.length > 0;
        if (!writeBack && !migrate) {
          historyItems = merged;
          historyLoaded = true;
          return;
        }
        const saved = await writeHistory(merged);
        if (token !== historyToken || !persistEnabled) {
          if (persistEnabled) await writeHistory(historyItems);
          return;
        }
        historyItems = merged;
        historyLoaded = true;
        if (saved) {
          for (const oldKey of processedOld) {
            if (token !== historyToken || !persistEnabled) break;
            await safeRemove(oldKey);
          }
        }
      } catch { /* Malformed or unavailable storage never blocks the tools page. */ }
    })();
    let wrapped: Promise<void>;
    wrapped = task.finally(() => { if (historyLoading === wrapped) historyLoading = null; });
    historyLoading = wrapped;
    return wrapped;
  };
  const togglePersist = async (next: boolean) => {
    if (!active()) return;
    if (!next) {
      historyToken++;
      historyLoading = null;
      persistEnabled = false;
      await safeSet(persistFlagKey, false);
      if (active()) actions.invalidate();
      return;
    }
    const flagSaved = await safeSet(persistFlagKey, true);
    if (!flagSaved) {
      persistEnabled = false;
      if (active()) actions.invalidate();
      return;
    }
    persistEnabled = true;
    if (!historyLoaded) {
      if (historyLoading) {
        await historyLoading;
        if (persistEnabled && historyLoaded) await writeHistory(historyItems);
      } else {
        await loadHistory(true);
      }
    } else {
      trimHistory(session, actions.now());
      await writeHistory(historyItems);
    }
    if (active()) actions.invalidate();
  };
  const readContext = actions.enhanceContext ?? buildEnhanceContext;
  const projectId = projectKey(root);
  const icon = root ? await safeRead(projectId) : undefined;
  const iconSearch = iconSearches.get(projectId) ?? defaultIconSearch();
  const iconTab = iconSearch.tab;
  const iconFilter = iconSearch[iconTab];
  const iconQuery = iconFilter.term.trim().toLowerCase();
  const foundEmoji = projectIcons.filter((item: string[]) =>
    [item[0] ?? '', item[1] ?? '', item[2] ?? '', item[3] ?? ''].some(text => text.toLowerCase().includes(iconQuery)));
  const foundLucide = projectLucideIcons.filter(item =>
    [item.k, item.zh, item.en, ...item.kw, `lucide:${item.k}`].some(text => String(text).toLowerCase().includes(iconQuery)));
  const found = iconTab === 'lucide' ? foundLucide : foundEmoji;
  const updateIconSearch = (change: (current: IconSearch) => IconSearch) => {
    if (!active() || !projectId) return;
    const current = iconSearches.get(projectId) ?? defaultIconSearch();
    const next = change({ tab: current.tab, emoji: { ...current.emoji }, lucide: { ...current.lucide } });
    iconSearches.set(projectId, next);
    if (iconSearches.size > 32) {
      const oldest = iconSearches.keys().next().value;
      if (typeof oldest === 'string') iconSearches.delete(oldest);
    }
    actions.invalidate();
  };
  const lookup = (term: string, page: number) => {
    if (!active()) return;
    updateIconSearch(current => ({ ...current, [current.tab]: { term: term.trim().slice(0, 48), page } }));
  };
  const selectIconTab = (tab: IconTab) => updateIconSearch(current => ({ ...current, tab }));
  const iconGlyphSource = root ? projectLucideGlyphSource(icon, 14, '#259eea') : undefined;
  const iconText = typeof icon === 'string' && /^lucide:/i.test(icon.trim()) ? '' : projectIcon(icon);
  const iconInputValue = projectIcon(icon);
  const saveManualIcon = async (value: string) => {
    if (!active()) return;
    const trimmed = value.trim();
    if (/^lucide:/i.test(trimmed)) {
      if (!trimmed.startsWith('lucide:') || !projectLucideGlyphSource(trimmed, 14, '#259eea')) return;
      await actions.set(projectId, trimmed);
      actions.invalidate();
      return;
    }
    const clean = projectIcon(trimmed);
    if (clean) await actions.set(projectId, clean);
    else await actions.remove(projectId);
    actions.invalidate();
  };
  const configured = await safeRead('enhance-model');
  const contextPolicy = normalizeEnhanceContext(await safeRead(contextPolicyKey));
  const setContextPolicy = async (change: Partial<EnhanceContextPolicy>) => {
    if (!active()) return;
    const current = normalizeEnhanceContext(contextPolicy);
    const next = normalizeEnhanceContext({ ...current, ...change });
    const stored = { enabled: next.enabled, turns: next.turns, maxChars: next.maxChars, allowFallback: next.allowFallback };
    try { await actions.set(contextPolicyKey, stored); } catch { if (active()) actions.invalidate(); return; }
    if (next.enabled !== current.enabled || next.turns !== current.turns ||
        next.maxChars !== current.maxChars || next.allowFallback !== current.allowFallback) {
      session.contextRevision++;
      const pending = session.contextRequest;
      session.contextRequest = undefined;
      if (pending) {
        try { pending.controller.abort(); } catch { /* Ignore abort errors. */ }
      }
    }
    if (active()) actions.invalidate();
  };
  const historyFlag = await safeRead(persistFlagKey);
  const saveHistory = historyFlag !== false;
  persistEnabled = saveHistory;
  if (saveHistory && !historyLoaded) {
    await (historyLoading ?? loadHistory(false));
  }
  const selectedModel = typeof configured === 'string' && configured.trim() ? configured : actions.model;
  const invalidModel = label('请使用 provider/model 格式。未提供供应商的历史名称仅供参考。',
    'Use provider/model. History entries without a provider are for reference only.');
  const choose = async (value: string) => {
    if (!active() || session.busy) return;
    const model = value.trim();
    if (model && !qualified(model)) return notify(invalidModel);
    if (model) await actions.set('enhance-model', model);
    else await actions.remove('enhance-model');
    if (active()) actions.invalidate();
  };
  const now = actions.now();
  trimHistory(session, now);
  const filter = session.models;
  const names = historyModels(actions.query, id).filter(name => name.toLowerCase().includes(filter.toLowerCase())).slice(0, 20);
  const current = actions.query.sessionId === id ? actions.query : undefined;
  const status = !current ? label('尚未查询', 'Not queried') : current.pending ? label('查询中', 'Loading') :
    current.error || (current.expires <= now ? label('上次结果已过期', 'Last result expired') : label('正常', 'OK'));
  const selectAlternate = (name: string) => {
    if (!active() || session.busy || (name && !qualified(name))) return;
    session.alternate = name;
    actions.invalidate();
  };
  const fill = async (value: string, item?: Revision) => {
    const valid = () => {
      if (!active()) return false;
      trimHistory(session, actions.now());
      return !item || historyItems.includes(item);
    };
    if (!valid() || !value.trim()) return;
    const occupied = label('输入框已有内容，未覆盖。请先保留现有草稿并清空输入框。', 'Composer already contains a draft. Save it and clear the composer first.');
    try {
      const draft = await actions.read();
      if (!valid()) return;
      if (draft.text.length) return await notify(occupied);
      // The host also refuses replace if a draft appeared between read and fill.
      const result = await actions.fill({ text: value, mode: 'replace' });
      if (!result.written) await notify(result.reason === 'draft' ? occupied :
        label('输入框暂不可用，未写入。', 'Composer unavailable. Nothing was inserted.'));
    } catch { await notify(label('无法安全填入，请从历史中复制。', 'Cannot safely fill the composer. Copy from history instead.')); }
  };
  const complete = async (kind: 'draft' | 'alternate' | 'probe') => {
    if (!active() || session.busy) return;
    const model = kind === 'alternate' ? alternate : selectedModel;
    if (!qualified(model)) return notify(invalidModel);
    const generation = session.generation;
    const startingContextRevision = session.contextRevision;
    const baseValid = () => active() && generation === session.generation;
    let requestValid = baseValid;
    const changed = label('模型或风格已变化，请确认后重试。', 'Model or style changed. Review and retry.');
    session.busy = true;
    actions.invalidate();
    let controller: AbortController | undefined;
    try {
      const before = kind === 'probe' ? '' : (await actions.read()).text;
      if (!baseValid()) return;
      if (kind !== 'probe' && (!before.trim() || before.length > 4096)) {
        return await notify(label('请输入 1–4096 字的非空草稿。未发送请求。', 'Enter a nonblank draft of 1–4096 characters. No request sent.'));
      }
      if (kind === 'alternate') {
        if (model !== session.alternate) return await notify(changed);
      } else if (kind !== 'probe') {
        const saved = await actions.get('enhance-model');
        if (!baseValid()) return;
        const current = typeof saved === 'string' && saved.trim() ? saved : actions.currentModel();
        if (model !== current) return await notify(changed);
      }
      if (kind === 'probe') {
        const result = await actions.complete({ model, prompt: 'Reply 1', maxTokens: 1, timeoutMs: 8000 });
        await notify(result.isAnswered ? label('模型已返回响应', 'Model replied') :
          label('未收到可用回复，无法确认连通性', 'No usable reply. Connectivity unconfirmed.'));
        return;
      }
      if (style !== session.style) return await notify(changed);
      const baseSystem = 'Rewrite the draft in its original language. Preserve intent, facts and constraints. Return only the rewritten prompt. Do not carry out the request. ' + styles[style][2];
      let system = baseSystem;
      let contextMeta: EnhanceContextMeta | undefined;
      let contextEnabled = false;
      if (contextPolicy.enabled) {
        if (session.contextRevision !== startingContextRevision) return;
        contextEnabled = true;
        const revision = startingContextRevision;
        controller = new AbortController();
        session.contextRequest = { controller, revision, policy: { ...contextPolicy } };
        requestValid = () => baseValid() && session.contextRevision === revision;
        let contextResult: EnhanceContextResult;
        try {
          const raw = readContext(id, contextPolicy);
          const meta = validEnhanceContextMeta(raw?.meta);
          if (!meta || !Array.isArray(raw?.turns) ||
              (meta.mode === 'context'
                ? raw.turns.length !== meta.actualTurns ||
                  raw.turns.some(turn => typeof turn?.user !== 'string' || typeof turn?.assistant !== 'string')
                : raw.turns.length !== 0)) {
            throw new Error('invalid context');
          }
          contextResult = { meta, turns: meta.mode === 'context' ? raw.turns : [] };
        } catch {
          if (!requestValid()) return;
          if (!contextPolicy.allowFallback) {
            if (session.contextRequest?.controller === controller) session.contextRequest = undefined;
            session.contextNote = enhanceContextNote(enhanceContextDraftResult(contextPolicy, 'unavailable').meta, zh);
            if (active()) actions.invalidate();
            return;
          }
          contextResult = enhanceContextDraftResult(contextPolicy, 'fallback');
        }
        if (!requestValid()) return;
        contextMeta = contextResult.meta;
        if (contextResult.meta.mode === 'context') system = formatEnhanceContext(baseSystem, contextResult);
      }
      const start = actions.now();
      const request = { model, prompt: before, maxTokens: 1600, timeoutMs: 25000, system,
        ...(controller ? { signal: controller.signal } : {}) };
      const reply = await actions.complete(request);
      if (!requestValid()) return;
      if (!reply.isAnswered || !reply.text.trim()) return await notify(label('增强失败，原草稿已保留。未自动重试。', 'No usable rewrite. Draft preserved. No automatic retry.'));
      const ended = actions.now();
      const after = reply.text.slice(0, 8192).replace(/[\uD800-\uDBFF]$/, '');
      const entry: Revision = { before, after, style, model, shortened: after.length < reply.text.length,
        ms: Math.max(0, ended - start), tokens: reply.usage ? reply.usage.inputTokens + reply.usage.outputTokens : null, at: ended,
        ...(contextEnabled && contextMeta ? { context: contextMeta } : {}) };
      trimHistory(session, ended);
      historyItems = mergeHistory([entry], historyItems, ended);
      session.search = '';
      session.selected = entry;
      session.copy = undefined;
      session.contextNote = enhanceContextNote(contextEnabled && contextMeta ? contextMeta :
        enhanceContextDraftResult(contextPolicy, 'disabled').meta, zh);
      if (persistEnabled) {
        historyToken++;
        historyLoading = null;
        historyLoaded = true;
        await writeHistory(historyItems);
      }
    } catch {
      if (requestValid()) await notify(label('无法读取草稿或调用模型，未自动重试。', 'Draft or model unavailable. No automatic retry.'));
    } finally {
      if (controller && session.contextRequest?.controller === controller) session.contextRequest = undefined;
      session.busy = false;
      if (active()) actions.invalidate();
    }
  };
  const select = (item?: Revision, copy?: 'before' | 'after') => {
    if (!active()) return;
    trimHistory(session, actions.now());
    if (item && !historyItems.includes(item)) return;
    session.selected = item;
    session.copy = copy;
    actions.invalidate();
  };
  const search = (term: string) => {
    if (!active()) return;
    trimHistory(session, actions.now());
    session.search = term.trim().slice(0, 128);
    select();
  };
  const removeRevision = async (item: Revision) => {
    if (!active()) return;
    trimHistory(session, actions.now());
    if (!historyItems.includes(item)) return;
    historyItems = historyItems.filter(entry => entry !== item);
    if (!historyItems.length) session.search = '';
    if (persistEnabled) {
      historyToken++;
      historyLoading = null;
      historyLoaded = true;
      await writeHistory(historyItems);
    }
    select();
  };
  const clearHistory = async () => {
    if (!active()) return;
    for (const item of sessions.values()) item.generation++;
    historyItems = [];
    session.search = '';
    session.selected = undefined;
    session.copy = undefined;
    const token = ++historyToken;
    historyLoading = null;
    if (persistEnabled) {
      historyLoaded = true;
      const saved = await writeHistory([]);
      if (saved && token === historyToken && persistEnabled) {
        const oldKeys = legacyKeysOf(await safeKeys());
        for (const oldKey of oldKeys) {
          if (token !== historyToken || !persistEnabled) break;
          await safeRemove(oldKey);
        }
      }
    }
    if (active()) actions.invalidate();
  };
  const word = session.search.toLowerCase();
  const matches = historyItems.filter(item => !word || [item.before, item.after, item.model].some(value => value.toLowerCase().includes(word)));
  const revision = session.selected && matches.includes(session.selected) ? session.selected : matches[0];
  const preview = (content: string) => content.length <= 700 ? content : content.slice(0, 700).replace(/[\uD800-\uDBFF]$/, '') + '…';
  const comparison = (item: Revision, index: number) => {
    const side = (part: 'before' | 'after') => {
      const original = part === 'before';
      const title = original ? label('原文', 'Original') : label('改写', 'Rewrite');
      const expanded = session.copy === part;
      return Box({ key: `revision-${part}`, direction: 'column', gap: '1', children: [
        Text({ weight: 'semibold', size: 'sm', children: `${title} · ${item[part].length} ${label('字', 'characters')}` }),
        text(preview(item[part])),
        Box({ direction: 'row', gap: '1', wrap: true, children: [
          Button({ key: original ? `fill-before-${index}` : `fill-${index}`, size: 'sm',
            label: original ? label('重用原文', 'Reuse original') : label('填入空白输入框', 'Fill empty composer'),
            onPress: () => fill(item[part], item) }),
          Button({ key: `copy-${part}-${index}`, icon: 'copy', size: 'sm',
            label: expanded ? label('收起复制区', 'Hide copy block') : original ? label('复制原文…', 'Copy original…') : label('复制改写…', 'Copy rewrite…'),
            onPress: () => select(item, expanded ? undefined : part) }),
        ] }),
        expanded && text(label('在下方代码块中复制内容。', 'Copy the text from the code block below.')),
        expanded && Code({ key: `revision-copy-${part}`, source: item[part], wrap: true }),
      ] });
    };
    return Box({ key: `revision-${index}`, direction: 'column', gap: '2', padding: '2', border: true, radius: 'md', children: [
      text(`${item.model} · ${styles[item.style][zh ? 0 : 1]} · ${item.ms} ms · ${item.tokens ?? '—'} tokens`),
      item.context && Text({ key: 'revision-context', size: 'sm', tone: 'secondary',
        children: enhanceContextNote(item.context, zh) }),
      item.context && Text({ key: 'revision-context-detail', size: 'sm', tone: 'secondary',
        children: zh ? `上下文明细：请求 ${item.context.requestedTurns} 轮 · 实际 ${item.context.actualTurns} 轮 · 消息 ${item.context.messageCount} 条 · 字符 ${item.context.contextChars} · ${item.context.truncated ? '已裁剪' : '未裁剪'}`
          : `Context detail: requested ${item.context.requestedTurns} turns · actual ${item.context.actualTurns} turns · ${item.context.messageCount} messages · ${item.context.contextChars} chars · ${item.context.truncated ? 'trimmed' : 'not trimmed'}` }),
      side('before'), item.shortened && text(label('长回复仅保留前 8192 字。', 'Only the first 8192 characters were kept.')), side('after'),
      Button({ key: `remove-revision-${index}`, size: 'sm', variant: 'plain', label: label('删除这条历史', 'Delete this revision'),
        onPress: () => removeRevision(item) }),
    ] });
  };
  return Box({ direction: 'column', gap: '3', children: [
    Text({ weight: 'semibold', children: label('增强提示词', 'Enhance prompt') }),
    text(label('每次点击增强，仅将输入框当前草稿发送给按钮上的模型一次，可能产生费用。原稿保留，失败后不自动切换模型。',
      'Each enhancement sends the current composer draft once to the model named on the button. Charges may apply. Keeps the draft and never switches models automatically.')),
    Text({ size: 'sm', weight: 'medium', children: label('改写风格', 'Rewrite style') }),
    Box({ direction: 'row', wrap: true, gap: '1', children: (Object.keys(styles) as Style[]).map(name => Button({
      key: `style-${name}`, size: 'sm', label: styles[name][zh ? 0 : 1], disabled: session.busy,
      variant: name === style ? 'default' : 'plain', tone: name === style ? 'accent' : 'secondary', onPress: () => {
        if (!active() || session.busy) return;
        session.style = name;
        actions.invalidate();
      },
    })) }),
    Input({ key: 'enhance-model', label: label('增强模型 provider/model，留空跟随会话', 'provider/model, blank follows session'),
      value: typeof configured === 'string' ? configured : '', placeholder: actions.model, submitLabel: label('保存', 'Save'),
      onSubmit: choose }),
    !qualified(selectedModel) && text(invalidModel),
    Button({ key: 'enhance-draft', label: contextPolicy.enabled
      ? `${label('增强草稿（含上下文）', 'Enhance with context')} · ${selectedModel}`
      : `${label('增强草稿', 'Enhance draft')} · ${selectedModel}`,
      disabled: session.busy || !qualified(selectedModel), onPress: () => complete('draft') }),
    alternate && [Button({ key: 'enhance-alternate', label: contextPolicy.enabled
      ? `${label('仅用备选增强一次（含上下文）', 'Rewrite once with alternate (with context)')} · ${alternate}`
      : `${label('仅用备选增强一次', 'Rewrite once with alternate')} · ${alternate}`,
      disabled: session.busy || !qualified(alternate), onPress: () => complete('alternate') }),
      Button({ key: 'clear-alternate', size: 'sm', label: label('清除备选', 'Clear alternate'), disabled: session.busy, onPress: () => selectAlternate('') })],
    text(label('连通测试只向所选模型发送一次固定短句，最多输出 1 token，可能产生费用。不会读取草稿。',
      'One fixed test prompt, up to 1 output token. Charges may apply. Your draft is not read.')),
    Button({ key: 'probe-model', label: `${label('单次测试', 'Test once')} · ${selectedModel}`,
      disabled: session.busy || !qualified(selectedModel), onPress: () => complete('probe') }),
    Switch({ key: 'enhance-context-enabled', checked: contextPolicy.enabled,
      label: label('携带近期会话上下文', 'Carry recent conversation context'),
      onChange: value => setContextPolicy({ enabled: value }) }),
    text(label('默认关闭。开启即授权当前及备用增强模型接收最近已完成的用户/助手主对话文本；不读取工具日志、附件、项目文件或子代理。近期正文仅暂存在本次运行内存，不写入设置或历史。关闭开关会取消在途的上下文请求。历史文本可能含敏感信息，请确认增强目标可信。',
      'Off by default. Enabling authorizes the current and alternate enhancement models to receive recent completed main user/assistant text; tool logs, attachments, project files and subagents are never read. Recent text stays in memory for this run only and is never written to settings or history. Turning the switch off cancels an in-flight context request. Recent text may contain sensitive information; only enable it for a trusted enhancement target.')),
    contextPolicy.enabled && [
      Text({ size: 'sm', weight: 'medium', children: label('历史对话轮数', 'Conversation turns') }),
      Box({ direction: 'row', wrap: true, gap: '1', children: ([1, 3, 5, 10] as const).map(n => Button({
        key: `enhance-context-turns-${n}`, size: 'sm',
        label: label(`${n} 轮`, `${n} ${n === 1 ? 'turn' : 'turns'}`),
        variant: contextPolicy.turns === n ? 'default' : 'plain', tone: contextPolicy.turns === n ? 'accent' : 'secondary',
        onPress: () => setContextPolicy({ turns: n }),
      })) }),
      Text({ size: 'sm', weight: 'medium', children: label('上下文长度上限', 'Context character limit') }),
      Box({ direction: 'row', wrap: true, gap: '1', children: ([4000, 8000, 12000, 20000] as const).map(n => Button({
        key: `enhance-context-chars-${n}`, size: 'sm', label: label(`${n} 字`, `${n} chars`),
        variant: contextPolicy.maxChars === n ? 'default' : 'plain', tone: contextPolicy.maxChars === n ? 'accent' : 'secondary',
        onPress: () => setContextPolicy({ maxChars: n }),
      })) }),
      Switch({ key: 'enhance-context-fallback', checked: contextPolicy.allowFallback,
        label: label('读取失败时仅增强草稿', 'Draft-only on context failure'),
        onChange: value => setContextPolicy({ allowFallback: value }) }),
    ],
    session.contextNote && Text({ key: 'enhance-context-note', size: 'sm', tone: 'secondary', children: session.contextNote }),
    Text({ weight: 'semibold', children: label('增强历史（全部会话）', 'Enhancement history (all sessions)') }),
    text(label(`默认开启。开启后，增强历史在所有会话和工作区共享并保存在本机（最多 ${historyLimit} 条、${historyDays} 天），可随时删除或清空。关闭后仅本次运行内存可用，重载后内存清空；此前已保存到本机的历史副本保留，重新开启后恢复，可在面板删除或清空。搜索、复制和重用不调用模型，重用只填入空白输入框，不覆盖草稿。`,
      `On by default. When on, enhancement history is shared across all sessions and workspaces and saved on this machine (up to ${historyLimit} records, ${historyDays} days), and can be deleted or cleared anytime. When off, history stays in memory for this run only and clears on reload; previously saved local history copies remain and return when re-enabled, and can be deleted or cleared in the panel. Search, copy and reuse make no model requests; reuse fills an empty composer only and never overwrites a draft.`)),
    Switch({ key: 'enhance-history-persist', checked: saveHistory,
      label: label('在本机保存增强历史', 'Save enhancement history on this machine'), onChange: togglePersist }),
    historyItems.length > 0 ? [
      Input({ key: 'revision-filter', label: label('搜索原文、改写或模型', 'Search originals, rewrites or models'), value: session.search,
        submitLabel: label('搜索', 'Search'), onSubmit: search }),
      session.search && Button({ key: 'clear-revision-filter', size: 'sm', label: label('清除搜索', 'Clear search'), onPress: () => search('') }),
      !matches.length && text(label('没有匹配的增强历史。', 'No matching revisions.')),
      Box({ direction: 'row', wrap: true, gap: '1', children: matches.map((item, i) => Button({ key: `select-revision-${i}`,
        label: `#${historyItems.length - historyItems.indexOf(item)} · ${Array.from(item.before.trim().replace(/\s+/g, ' ')).slice(0, 20).join('')}`,
        size: 'sm', variant: item === revision ? 'default' : 'plain', onPress: () => select(item),
      })) }),
      revision && comparison(revision, matches.indexOf(revision)),
      Button({ key: 'clear-revisions', label: label('清除增强历史', 'Clear enhancement history'),
        onPress: () => clearHistory() }),
    ] : text(label('暂无增强历史。', 'No revisions yet.')),
    Text({ weight: 'semibold', children: label('本地模型记录', 'Local model history') }),
    text(label('点击模型名设为主模型，或选为本会话备选。备选仅在你点击其增强按钮时使用。缺少供应商的名称仅供参考。',
      'Choose a model name as primary or select a session alternate. The alternate runs only on its own button. Unqualified names are reference only.')),
    qualified(actions.model) && Button({ key: 'alternate-session-model', size: 'sm', disabled: session.busy,
      label: `${label('用会话模型作为备选', 'Use session model as alternate')} · ${actions.model}`, onPress: () => selectAlternate(actions.model) }),
    actions.modelButton,
    Input({ key: 'model-filter', label: label('筛选历史名称', 'Filter history'), value: filter,
      submitLabel: label('筛选', 'Filter'), onSubmit: value => {
        if (!active()) return;
        session.models = value.trim().slice(0, 128);
        actions.invalidate();
      } }),
    !names.length && text(label('暂无匹配记录', 'No matching records')),
    ...names.map((name, index) => qualified(name) ? Box({ direction: 'row', gap: '1', wrap: true, children: [
      Button({ key: `history-model-${index}`, label: name, disabled: session.busy, onPress: () => choose(name) }),
      Button({ key: `alternate-model-${index}`, label: name === alternate ? label('已选备选', 'Selected alternate') : label('设为备选', 'Use as alternate'),
        disabled: session.busy, size: 'sm', onPress: () => selectAlternate(name) }),
    ] }) : text(`${name} · ${label('供应商待确认', 'Provider required')}`)),
    Text({ weight: 'semibold', children: label('上下文', 'Context') }),
    text(`${usage?.context?.tokens ?? '—'} / ${usage?.context?.window ?? '—'} tokens`),
    text(label('仅填入命令，确认发送由你决定。', 'Inserts the command for your review.')),
    Button({ key: 'compact-draft', label: label('填入 /compact', 'Prepare /compact'), onPress: () => fill('/compact') }),
    root && (iconGlyphSource
      ? Box({ key: 'project-title', direction: 'row', align: 'center', gap: '1', children: [
          Svg({ key: 'project-glyph', width: 14, height: 14, alt: label('项目图标', 'Project icon'), source: iconGlyphSource }),
          Text({ weight: 'semibold', children: root }),
        ] })
      : Text({ weight: 'semibold', children: `${iconText || '📁'} ${root}` })),
    root && text(label('复制下方工作区路径，粘贴到文件资源管理器地址栏并回车。',
      'Copy this workspace path into your file manager address bar and press Enter.')),
    root && Code({ key: 'workspace-path', source: root, wrap: true }),
    root && Input({ key: 'project-icon', value: iconInputValue, placeholder: label('项目图标或短名', 'Project icon or initials'), submitLabel: label('保存', 'Save'),
      onSubmit: saveManualIcon }),
    root && Box({ direction: 'row', wrap: true, gap: '1', children: [
      Button({ key: 'icon-tab-emoji', label: label('表情', 'Emoji'), size: 'sm',
        variant: iconTab === 'emoji' ? 'default' : 'plain', tone: iconTab === 'emoji' ? 'accent' : 'secondary',
        onPress: () => selectIconTab('emoji') }),
      Button({ key: 'icon-tab-lucide', label: label('矢量图标', 'Icons'), size: 'sm',
        variant: iconTab === 'lucide' ? 'default' : 'plain', tone: iconTab === 'lucide' ? 'accent' : 'secondary',
        onPress: () => selectIconTab('lucide') }),
    ] }),
    root && Input({ key: 'icon-search', label: label('搜索项目图标', 'Search project icons'), value: iconFilter.term,
      submitLabel: label('搜索', 'Search'), onSubmit: term => lookup(term, 0) }),
    root && Box({ direction: 'row', wrap: true, gap: '1', children: [
      ...(iconTab === 'emoji'
        ? foundEmoji.slice(iconFilter.page * 12, iconFilter.page * 12 + 12).map(([symbol, cn, en], i) => Button({
            key: `pick-icon-${i}`, label: `${symbol} ${label(cn, en)}`, size: 'sm', variant: 'plain', onPress: async () => {
              if (!active()) return;
              await actions.set(projectId, projectIcon(symbol));
              actions.invalidate();
            } }))
        : foundLucide.slice(iconFilter.page * 12, iconFilter.page * 12 + 12).map((entry, i) => Box({
            key: `pick-icon-row-${i}`, direction: 'row', align: 'center', gap: '1', children: [
              Svg({ key: `pick-icon-glyph-${i}`, width: 18, height: 18, alt: label(entry.zh, entry.en),
                source: projectLucideGlyphSource('lucide:' + entry.k, 18, '#94969f') || '' }),
              Button({ key: `pick-icon-${i}`, label: `${label(entry.zh, entry.en)} · ${entry.k}`, size: 'sm', variant: 'plain', onPress: async () => {
                if (!active()) return;
                await actions.set(projectId, 'lucide:' + entry.k);
                actions.invalidate();
              } }),
            ] }))),
      Button({ key: 'icon-prev', label: '←', size: 'sm', disabled: iconFilter.page === 0, onPress: () => lookup(iconFilter.term, iconFilter.page - 1) }),
      text(`${found.length ? iconFilter.page + 1 : 0} / ${Math.ceil(found.length / 12)}`),
      Button({ key: 'icon-next', label: '→', size: 'sm', disabled: (iconFilter.page + 1) * 12 >= found.length, onPress: () => lookup(iconFilter.term, iconFilter.page + 1) }),
      Button({ key: 'reset-icon', label: label('恢复文件夹图标', 'Restore folder icon'), size: 'sm', onPress: async () => {
        if (!active()) return;
        await actions.remove(projectId);
        actions.invalidate();
      } }),
    ] }),
    Text({ key: 'diagnostic-title' , weight: 'semibold', children: `${label('本地诊断', 'Local diagnostics')} · ${actions.version}` }),
    text(`${label('会话统计', 'Session usage')} ${usage ? 'OK' : '—'} · MCP ${current?.scope || '—'} · ${status}`),
    text(`${label('工作区', 'Workspace')} ${root ? 'OK' : '—'} · Git ${current?.gitAvailable ? label('已绑定', 'Bound') : label('未确认', 'Unconfirmed')}`),
    text(label('运行 /zusage-doctor 检查会话、窗口容量和最近一次本地查询状态。', 'Run /zusage-doctor to check the session, context window and last local query.')),
    Text({ weight: 'semibold', children: label('更新记录', 'Release notes') }),
    text(label('0.3.41 · Windows 悬停判定改为状态栏图标与后随文字的共同容器：读取该行容器并按整项几何（图标 + 后随文字 + 内边距）命中，文字、图标与四周留白都可触发，项间空隙与按钮仍不触发。', '0.3.41 · Windows hover hit-testing now uses the shared container of each status icon and its following text: the row container resolves to whole-item geometry (icon + following text + padding), covering text, icon and padding while gaps and buttons still do not trigger.')),
    text(label('0.3.40 · 增强版新增只读 /resource-monitor status/report/benchmark/restore 命令：读取一次资源采样并脱敏输出，失败或缺失显示 unavailable，不弹面板、不改设置。', '0.3.40 · The enhanced package adds read-only /resource-monitor status/report/benchmark/restore commands: one resource sample with redacted output, unavailable for failures or missing values, no panel or setting changes.')),
    text(label('0.3.39 · 资源中心与系统悬停卡补充 GPU 利用率（Windows PDH GPU Engine 仅取 engtype_3D 最大值，首拍基线为 —），仍缺温度/完整进程树。', '0.3.39 · The resource center and system hover card add GPU utilization (Windows PDH GPU Engine, maximum engtype_3D counter, first sample shows —); temperature and full process tree remain unavailable.')),
    text(label('0.3.38 · 系统悬停卡展示运行时间、进程数、电池、磁盘/网络速率与 MCP 累计 I/O；旧快照保持原尺寸，缺失显示 —，畸形值忽略。', '0.3.38 · The system hover card now shows uptime, process count, battery, disk/network rates and cumulative MCP I/O; old snapshots keep their original size, missing values show — and malformed values are ignored.')),
    text(label('0.3.37 · 资源中心补充系统全盘读写速率与全部网络接口收发速率，使用 Windows PDH 本地只读采样；首拍基线为 —，网络多接口求和并跳过失败项，仍缺 GPU/温度/进程树。', '0.3.37 · The resource center adds system disk read/write rates and total network receive/send rates via local read-only Windows PDH counters; first samples show —, network interfaces are summed with failures skipped, and GPU/temperature/process tree remain unavailable.')),
    text(label('0.3.36 · 统计详情费用页签始终保留并在费用关闭时禁用提示，本轮/上一轮范围隐藏趋势页签并回退总览；其他页签、导出与查询行为不变。', '0.3.36 · The inspector keeps its Cost tab visible with a disabled off-state notice, hides trend tabs for latest/previous turn ranges and falls back to Overview; other tabs, exports and queries stay unchanged.')),
    text(label('0.3.35 · 资源中心补充 Windows 本地只读指标：系统运行时间、进程数、电池状态与 MCP 进程累计 I/O 字节；缺测不伪造 0，脱敏报告纳入新字段。', '0.3.35 · The resource center adds local read-only Windows metrics: uptime, process count, battery status and cumulative MCP process I/O bytes; missing values are not coerced to 0 and the redacted report includes them.')),
    text(label('0.3.34 · 统计详情总览新增每轮平均费、每请求均价、每百万 Token 单价（仅精确牌价口径）、平均 Token/请求与思考占比；缺测显示 —，关闭费用时隐藏费用均值。', '0.3.34 · The inspector overview now shows avg cost per turn, avg cost per request, cost per M tokens (exact prices only), avg tokens per request and reasoning share; missing values show — and cost averages hide when costs are off.')),
    text(label('0.3.33 · 工具与代理页新增宿主子代理卡片，只读当前会话子代理状态并支持手动刷新；匹配已观察轮次补充耗时、用量与最近工具，不显示提示词、结果、模型或费用。', '0.3.33 · Tools & agents now shows host subagents for the current session with manual refresh; matched observed turns add duration, usage and recent tools without prompts, answers, models or cost.')),
    text(label('0.3.32 · 项目图标支持原版内置 Lucide 矢量图标，可按中英文、关键词或 lucide 键搜索、选择并在状态条/面板显示；保留 Emoji、短名与手动输入校验。', '0.3.32 · Project icons now include the original built-in Lucide vector set with bilingual, keyword and lucide-key search and selection in the status bar and panel, while preserving Emoji, short names and manual input validation.')),
    text(label('0.3.31 · 会话上下文正文清洗对齐原版：用户链接与会话引用中性化、助手保留路径/链接，历史详情显示完整上下文计数与裁剪状态。', '0.3.31 · Conversation context cleaning now matches the original: user links and session references are neutralized, assistant paths and links are preserved, and history details show full context counts and trim state.')),
    text(label('0.3.30 · 增强提示词可携带近期已完成的主会话上下文，默认关闭且仅暂存内存；支持轮数/长度上限、读取失败回退、在途取消与历史状态标记。', '0.3.30 · Enhancement can carry recent completed main conversation context, off by default and memory-only; includes turn/character limits, failure fallback, in-flight cancellation and history status labels.')),
    text(label('0.3.29 · 统计详情、排行、报告与导出的搜索支持项目显示名；可与模型、会话、日期和精确筛选叠加，旧库与原有搜索目标保持兼容。', '0.3.29 · Search in reports, rankings, dashboards and exports matches project display names alongside models, sessions, dates and exact filters, with old databases and search targets preserved.')),
    text(label('0.3.28 · 增强历史所有会话共享并默认保存在本机；旧版按键历史自动合并迁移，关闭开关保留已存副本，重新开启恢复。', '0.3.28 · Enhancement history is shared across all sessions and saved locally by default; legacy per-key history migrates automatically, turning the switch off keeps saved copies, and re-enabling restores them.')),
    text(label('0.3.27 · 匿名显示其他本地固定卷（最多 6 个，仅顺序与数值），主卷可回退到其他卷；无盘符、路径或卷标。', '0.3.27 · Show up to six anonymous extra local fixed volumes with order and numbers only; the main disk can fall back to another volume, with no drive letters, paths or labels.')),
    text(label('0.3.26 · 增强历史可选本机持久化，默认关闭；开启后按会话与工作区保存最近 100 条、30 天，关闭开关或清除会删除本机副本。', '0.3.26 · Optional local persistence for enhancement history, off by default; when enabled, keep the last 100 revisions within 30 days per session and workspace, and delete the local copy when turned off or cleared.')),
    text(label('0.3.25 · 多伙伴各自保存轻戳、方向与 2 秒反应，状态栏 ⇄ 切换目标，设置页可单只轻戳；旧共享状态安全迁移。', '0.3.25 · Give each pal independent poke, direction and 2-second reaction state, add ⇄ target switching in the bar and per-pal pokes in settings; migrate old shared state safely.')),
    text(label('0.3.24 · 增强历史每组在内存中保留 30 天内最近 100 条，超期或超出自动裁剪；运行器重载后清空，不写入插件存储或本地文件。', '0.3.24 · Keep the latest 100 session revisions per group within 30 days in memory; expired or excess entries are trimmed, and history clears on runner reload without writing plugin storage or local files.')),
    text(label('0.3.23 · 项目卷优先作为磁盘主卷参与状态条读数与阈值告警；系统页可分别开启当前项目卷和系统卷。', '0.3.23 · Prefer the project volume as the main disk for status readings and threshold alerts; toggle project and system volumes independently on the system page.')),
    text(label('0.3.22 · 读取项目显示名或工作区目录末段，在项目排行、对比、详情、悬停卡与导出中显示；缺失或旧库回退项目编号。', '0.3.22 · Resolve project display names or workspace basenames for rankings, comparisons, details, hover cards and exports; fall back to project IDs when missing.')),
    text(label('0.3.21 · 悬停探测不再要求鼠标静止，项内轻微抖动保持等待；移动时降低探测频率且不查树回退，静止后完整验证。', '0.3.21 · Hover probing no longer requires a still mouse. Movement inside the item keeps dwell timing; moving probes are throttled without tree fallback, and stillness runs a full check.')),
    text(label('0.3.20 · 悬停热区扩展到图标、数值、单位与整项内留白；快速路径未命中时有界回退 UIA 几何，不读文字名称。', '0.3.20 · Hover targets cover the icon, value, unit and item padding; a bounded UIA geometry fallback runs only on a miss without reading text names.')),
    text(label('0.3.19 · 每个活跃 Windows 会话每 10 分钟为悬停连接续期，MCP 重连后更新悬停标记。', '0.3.19 · Refresh the hover connection every 10 minutes for each active Windows session and update hover markers after an MCP reconnect.')),
    text(label('0.3.18 · 识别工作区所在固定卷，在资源中心与悬停卡显示项目卷读数；告警仍只按系统卷。', '0.3.18 · Recognize the workspace fixed volume in resources and hover cards; alerts still follow the system volume.')),
    text(label('0.3.17 · 核验实时读数并保留原图模式的次数，支持一键置顶。', '0.3.17 · Verified live counts in ZCode layout and one-click item priority.')),
    text(label('0.3.16 · 三种布局、主轮及子代理任务明细和精确下钻。', '0.3.16 · Three layouts and exact main / subagent task details.')),
    text(label('0.3.15 · 单行紧凑、悬停时延、本机资源体检及离线行情。', '0.3.15 · Compact bar, hover delays, local resource checks and offline prices.')),
    text(label('0.3.14 · 最近一轮耗时、原版速度档位、本地轮播词包与伙伴互动。', '0.3.14 · Latest turn timings, speed tiers, offline phrase packs and pixel pals.')),
    text(label('0.3.13 · 窄屏布局、可选详情按钮、闰年和最近响应会话统计。', '0.3.13 · Narrow layouts, optional detail buttons, leap-year ranges and session response statistics.')),
    text(label('0.3.12 · 会话精确下钻、牌价覆盖、自动趋势、悬停等待和状态格详情入口。', '0.3.12 · Exact session drill-down, price coverage, automatic trends, hover delay and per-item shortcuts.')),
    text(label('0.3.11 · 本轮与会话明细、模型费用排序和选择联动。', '0.3.11 · Turn and session details, sortable model costs and linked row selection.')),
    text(label('0.3.10 · 速度历史按范围、时间、模型对比，增加日历、柱状图、上下文和工具明细。', '0.3.10 · Compare speed by scope, period and model, with calendar, bars, context and tool details.')),
    text(label('0.3.9 · 项目钻取、跨项目对比及各组实测响应排序与导出。', '0.3.9 · Explore a project, compare projects, sort and export measured response times across groups.')),
    text(label('0.3.8 · Windows 信息卡支持固定和关闭，五张用量卡增加可排序、可翻页的模型明细。', '0.3.8 · Pin and close Windows cards. Sort and page through model details in five usage cards.')),
    text(label('0.3.7 · Windows 速度卡支持切换最近、今天、7 天和 30 天，支持固定和关闭。', '0.3.7 · Switch between recent, today, 7 and 30 days, pin or close the Windows speed card.')),
    text(label('0.3.6 · 多仓库 Git 状态、提示词改写风格与手选备选模型、会话历史对照和搜索。',
      '0.3.6 · Multi-repository Git status, prompt styles, manual alternate models, revision comparison and search.')),
    text(label('0.3.5 · 性能分布、昨日同期、响应费用、工具记录和伙伴设置。', '0.3.5 · Performance distributions, prior-day comparisons, response costs, tools and companions.')),
    text(label('0.3.4 · 完整排行、模型多选、月历热力图、用量卡模型占比和批量导出。', '0.3.4 · Paged rankings, model filters, calendar, model shares and bulk export.')),
    text(label('0.3.3 · 本地统计自动更新、最近响应速率、项目标记与上下文进度环。', '0.3.3 · Local auto-refresh, response rate, workspace marker and context ring.')),
    text(label('0.3.2 · 模型历史与实测性能、上下文水位、时段短语和诊断。', '0.3.2 · Model history and performance, context tracking, scheduled phrases and diagnostics.')),
    text(label('0.3.1 · 起止日期、上一轮、工作树、双伙伴与 13 项悬停。', '0.3.1 · Date ranges, previous turn, worktrees, paired pals and 13 hover cards.')),
    text(label('0.3.0 · 原生统计详情、历史查询、图表和导出。', '0.3.0 · Native reports, history, charts and exports.')),
  ] });
}
