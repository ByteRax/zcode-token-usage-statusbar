  /* ---------- 受信扩展动画运行时 ----------
   * 职责：按 pet-lib-anim-list 惰性发现内置扩展（当前只有 local-glm-girl），经 zuPetClient.loadAsset
   * 取扩展图集字节、createImageBitmap 解码后挂到 sprite adapter（attachExt）；同一位图引用计数共享，
   * adapter.dispose 时释放（refs 归零 close）。
   * 边界：顶层零副作用；失败不重试风暴（条目 60s 冷却）；迟到/旧代/释放按既有解码缓存纪律；
   * 无 zuPetClient / 扩展列表 supported:false 时恒 no-op。跨分片只在调用时解析。 */
  var ZU_PET_ANIM_RT_LIST_TTL_MS = 5 * 60 * 1000;
  var ZU_PET_ANIM_RT_FAIL_RETRY_MS = 60 * 1000;
  var zuPetAnimRtState = {
    list: null, listAt: 0, listPending: false, listWaiters: [],
    entries: { }   // petKey → { status: "pending"|"ready"|"failed", refs, bitmap, actions, sleep, ext, at, waiters: [adapterHandle] }
  };

  function zuPetAnimRtNow() {
    if (typeof Date === "function" && Date.now) return Date.now();
    return 0;
  }

  function zuPetAnimRtRequestList(done) {
    var now = zuPetAnimRtNow();
    if (zuPetAnimRtState.list && now - zuPetAnimRtState.listAt < ZU_PET_ANIM_RT_LIST_TTL_MS) {
      done(zuPetAnimRtState.list);
      return;
    }
    zuPetAnimRtState.listWaiters.push(done);
    if (zuPetAnimRtState.listPending) return;
    zuPetAnimRtState.listPending = true;
    var finish = function (reply) {
      zuPetAnimRtState.listPending = false;
      var ok = reply && reply.ok === true && reply.protocol ? reply : null;
      if (ok) { zuPetAnimRtState.list = ok; zuPetAnimRtState.listAt = zuPetAnimRtNow(); }
      var waiters = zuPetAnimRtState.listWaiters.splice(0, zuPetAnimRtState.listWaiters.length);
      for (var i = 0; i < waiters.length; i++) {
        try { waiters[i](ok); } catch (e) { }
      }
    };
    if (typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.request !== "function") {
      finish(null);
      return;
    }
    try {
      zuPetClient.request("pet-lib-anim-list", {}, function (reply) {
        var support = reply && reply.kind === "unsupported";
        finish(support ? null : reply);
      });
    } catch (e) {
      finish(null);
    }
  }

  function zuPetAnimRtExtFor(petKey) {
    var list = zuPetAnimRtState.list;
    if (!list || !list.extensions || !list.extensions.length) return null;
    for (var i = 0; i < list.extensions.length; i++) {
      if (list.extensions[i] && list.extensions[i].petKey === petKey) return list.extensions[i];
    }
    return null;
  }

  function zuPetAnimRtEntryOf(petKey) {
    var entry = zuPetAnimRtState.entries[petKey];
    if (!entry) {
      entry = { status: "pending", refs: 0, bitmap: null, actions: null, sleepSets: null, ext: null, at: 0, waiters: [] };
      zuPetAnimRtState.entries[petKey] = entry;
    }
    return entry;
  }

  function zuPetAnimRtSettle(entry, bitmap, ext) {
    if (entry.status === "ready") return;
    entry.status = "ready";
    entry.bitmap = bitmap || null;
    entry.actions = ext && ext.actions ? ext.actions : null;
    entry.sleepSets = ext && ext.sleepSets ? ext.sleepSets : null;
    entry.ext = ext || null;
    var waiters = entry.waiters.splice(0, entry.waiters.length);
    for (var i = 0; i < waiters.length; i++) {
      try { waiters[i](entry); } catch (e) { }
    }
  }

  function zuPetAnimRtFail(entry, petKey) {
    entry.status = "failed";
    entry.at = zuPetAnimRtNow();
    var waiters = entry.waiters.splice(0, entry.waiters.length);
    for (var i = 0; i < waiters.length; i++) {
      try { waiters[i](null); } catch (e) { }
    }
    try {
      if (typeof window !== "undefined" && window && window.__zusageDiag && typeof window.__zusageDiag.trackErr === "object" && window.__zusageDiag.trackErr) {
        window.__zusageDiag.trackErr.push("pet-anim-ext: decode failed for " + String(petKey).replace(/[^a-z0-9.-]/g, ""));
      }
    } catch (e) { }
  }

  function zuPetAnimRtDecode(entry, petKey, ext) {
    if (typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.loadAsset !== "function") {
      zuPetAnimRtFail(entry, petKey);
      return;
    }
    var sha = ext && ext.atlas && typeof ext.atlas.sha256 === "string" ? ext.atlas.sha256 : "";
    if (!/^[0-9a-f]{64}$/.test(sha)) {
      zuPetAnimRtFail(entry, petKey);
      return;
    }
    zuPetClient.loadAsset(petKey, sha, function (res) {
      if (!res || res.ok !== true || !res.blob) {
        zuPetAnimRtFail(entry, petKey);
        return;
      }
      var direct = res.blob && typeof res.blob.width === "number" && typeof res.blob.height === "number" ? res.blob : null;
      var settleBitmap = function (bitmap) {
        if (entry.refs === 0) {
          if (bitmap && bitmap.close) { try { bitmap.close(); } catch (e0) { } }
          if (entry.status === "pending") { entry.at = 0; }
          return;
        }
        if (bitmap.width !== (ext.atlas.width || 0) || bitmap.height !== (ext.atlas.height || 0)) {
          if (bitmap.close) bitmap.close();
          zuPetAnimRtFail(entry, petKey);
          return;
        }
        zuPetAnimRtSettle(entry, bitmap, ext);
      };
      if (direct) {
        settleBitmap(direct);   // 已解码位图直通（测试桩/宿主直供；同 zuPetDecodeStart 纪律）
        return;
      }
      if (typeof createImageBitmap !== "function") {
        zuPetAnimRtFail(entry, petKey);
        return;
      }
      createImageBitmap(res.blob).then(settleBitmap).catch(function () {
        zuPetAnimRtFail(entry, petKey);
      });
    });
  }

  /* mascot 挂载点（zuMascotAttachSprite 调用）：给 adapter 补扩展位图与动作表。
   * 返回释放句柄 {release()}（adapter.dispose 时调用）；拿不到扩展/未就绪时 handle 仍返回，
   * 就绪后由 entry waiter 再补挂（attach 幂等）。 */
  function zuPetAnimExtRuntimeAttach(adapter) {
    var handle = {
      released: false,
      petKey: adapter && adapter.petKey ? adapter.petKey : "",
      entry: null,
      release: function () {
        if (handle.released) return;
        handle.released = true;
        var entry = handle.entry;
        if (!entry) return;
        var wi = entry.waiters.indexOf(handle._waiter);
        if (wi >= 0) entry.waiters.splice(wi, 1);
        handle._waiter = null;
        entry.refs = Math.max(0, entry.refs - 1);
        if (entry.refs === 0 && entry.bitmap && entry.bitmap.close) {
          try { entry.bitmap.close(); } catch (e) { }
          entry.bitmap = null;
          entry.status = "pending";
          entry.at = 0;
        }
      }
    };
    if (typeof adapter === "undefined" || !adapter || adapter.disposed) return handle;
    // 自接线：adapter.dispose 经 extHandle 归还引用（mascot 侧无需再赋值，重复赋值无害）
    try { adapter.extHandle = handle; } catch (eW) { }
    var petKey = handle.petKey;
    if (typeof petKey !== "string" || petKey.indexOf("local-") !== 0) return handle;
    var entry = zuPetAnimRtEntryOf(petKey);
    handle.entry = entry;
    entry.refs++;
    var apply = function (e) {
      if (handle.released || adapter.disposed || !e || !e.bitmap) return;
      var frames = e.ext && e.ext.actionFrames && typeof e.ext.actionFrames === "object" ? e.ext.actionFrames : null;
      adapter.attachExt(e.bitmap, frames, e.sleepSets || null);
    };
    if (entry.status === "ready") {
      apply(entry);
    } else if (entry.status === "pending" || (entry.status === "failed" && (!entry.at || zuPetAnimRtNow() - entry.at >= ZU_PET_ANIM_RT_FAIL_RETRY_MS))) {
      if (entry.status === "failed") { entry.status = "pending"; entry.at = 0; }
      handle._waiter = apply;
      entry.waiters.push(apply);
      var now = zuPetAnimRtNow();
      if (entry.at && now - entry.at < ZU_PET_ANIM_RT_FAIL_RETRY_MS) return handle;
      entry.at = now;
      zuPetAnimRtRequestList(function (list) {
        if (handle.released || adapter.disposed) return;
        var ext = zuPetAnimRtExtFor(petKey);
        if (!ext || !list || list.caps && list.caps.supported === false) {
          if (entry.status === "pending") zuPetAnimRtFail(entry, petKey);
          return;
        }
        zuPetAnimRtDecode(entry, petKey, ext);
      });
    }
    return handle;
  }

  function zuPetAnimExtRuntimeRelease(handle) {
    if (handle && typeof handle.release === "function") handle.release();
  }

  /* 渲染端能力消费（B 预览/C2）：拿 pet-lib-anim-list 的 extensions+caps（带 TTL 缓存）。 */
  function zuPetAnimExtCaps(done) {
    zuPetAnimRtRequestList(function (list) {
      done(list || { ok: true, protocol: 1, extensions: [], caps: { supported: false, reason: "no-licensed-assets" } });
    });
  }
