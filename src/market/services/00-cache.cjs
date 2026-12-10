/* services/00-cache.cjs —— L1 SingleFlight、L2 TTL+LRU（字节记账）、last-good 双桶。
 * 不发请求、不定时清理（过期在读路径惰性淘汰）。
 * L2 三桶上限来自总纲 §6；字节记账按 Buffer.byteLength(JSON.stringify(entry))；
 * L2 + last-good 合计 > 5MB 时先驱 L2（最久未触达），仍超限再驱 last-good——
 * 保底数据比可再取的新鲜缓存更该留（引擎分册 §2.2）。 */
"use strict";

function mktCreateFlights() {
  const inflight = new Map();
  function merge(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try { return await fn(); } finally {
        /* 只清自己：代际 fence 后新请求的合并键不被旧代结算误删（M17g 语义） */
        if (inflight.get(key) === p) inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }
  return {
    merge,
    has(key) { return inflight.has(key); },
    size() { return inflight.size; },
    clear() { inflight.clear(); },
  };
}

function mktCreateCache(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const buckets = { quote: new Map(), intraday: new Map(), ohlc: new Map(), calendar: new Map(), news: new Map(), macro: new Map(), fundamental: new Map() };   // V4：宏观序列与基本面快照各自成桶   // 日 K 独立成桶（2026-12-05）：键含 limit、档位多，不挤占分时
  const lastGood = new Map();   // "capability|instrumentId" → {data, timing, generation, lastTouch, bytes}
  let totalBytes = 0;

  function bucketMax(name) {
    const v = mktIsOwn(MKT_LIMITS.l2Max, name);
    return v == null ? 4 : v;
  }

  function get(bucket, key, ttlMs) {
    const b = buckets[bucket];
    if (!b) return null;
    const e = b.get(key);
    if (!e) return null;
    const t = now();
    if (t - e.fetchedAt >= ttlMs) { b.delete(key); totalBytes -= e.bytes; return null; }   // 惰性淘汰
    e.lastTouch = t;   // LRU：读命中触达
    return e;
  }

  function set(bucket, key, value, fetchedAt) {
    const b = buckets[bucket];
    if (!b) return;
    const old = b.get(key);
    if (old) { totalBytes -= old.bytes; b.delete(key); }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(value)); } catch (e) { bytes = 0; }
    const entry = { key, value, fetchedAt, bytes, lastTouch: now() };
    b.set(key, entry);
    totalBytes += bytes;
    /* 桶内 LRU：驱逐最久未触达（区别旧草案的「最旧 at」） */
    while (b.size > bucketMax(bucket)) {
      let oldestKey = null, oldestTouch = Infinity;
      for (const [k, e] of b) { if (e.lastTouch < oldestTouch) { oldestTouch = e.lastTouch; oldestKey = k; } }
      if (oldestKey == null) break;
      totalBytes -= b.get(oldestKey).bytes;
      b.delete(oldestKey);
    }
    enforceBudget();
  }

  function del(bucket, key) {
    const b = buckets[bucket];
    if (!b) return;
    const e = b.get(key);
    if (e) { totalBytes -= e.bytes; b.delete(key); }
  }

  function getLastGood(key) {
    return lastGood.get(key) || null;
  }

  function setLastGood(key, payload) {
    const old = lastGood.get(key);
    if (old) { totalBytes -= old.bytes; lastGood.delete(key); }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(payload)); } catch (e) { bytes = 0; }
    lastGood.set(key, { data: payload.data, timing: payload.timing, generation: payload.generation, providerId: payload.providerId || null, lastTouch: now(), bytes });
    totalBytes += bytes;
    enforceBudget();
  }

  function clearLastGoodKey(key) {
    const e = lastGood.get(key);
    if (e) { totalBytes -= e.bytes; lastGood.delete(key); }
  }

  /* 字节记账超限：先淘汰 L2（最久未触达），再淘汰 last-good（最久未触达）。 */
  function enforceBudget() {
    if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) return;
    const l2 = [];
    for (const name of Object.keys(buckets)) {
      for (const [k, e] of buckets[name]) l2.push({ name, k, e });
    }
    l2.sort((a, b) => a.e.lastTouch - b.e.lastTouch);
    for (const item of l2) {
      if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) break;
      totalBytes -= item.e.bytes;
      buckets[item.name].delete(item.k);
    }
    if (totalBytes > MKT_LIMITS.memoryBudgetBytes) {
      const lg = [];
      for (const [k, e] of lastGood) lg.push({ k, e });
      lg.sort((a, b) => a.e.lastTouch - b.e.lastTouch);
      for (const item of lg) {
        if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) break;
        totalBytes -= item.e.bytes;
        lastGood.delete(item.k);
      }
    }
  }

  function clear() {
    for (const name of Object.keys(buckets)) buckets[name].clear();
    lastGood.clear();
    totalBytes = 0;
  }

  return {
    get, set, del,
    getLastGood, setLastGood, clearLastGoodKey,
    clear,
    bytesUsed() { return totalBytes; },
    sizes() {
      const out = {};
      for (const name of Object.keys(buckets)) out[name] = buckets[name].size;
      out.lastGood = lastGood.size;
      return out;
    },
  };
}
