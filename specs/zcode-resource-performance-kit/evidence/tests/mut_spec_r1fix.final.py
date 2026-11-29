# 第一轮审查漏网的 15 条（按代码位置重建）+ 本轮修复自带的变异。file 指变异落点：
# 读产物的测试（sysmon-*.test.cjs / inject-*.test.cjs / overlay-lifecycle / visibility）打产物或冷文件；
# 经 readOverlayPart 读分片的测试打分片。
INJ = "inject-main.cjs"
SY = "sysmon-client.cjs"
OBS, PATCH, PREG, BOOT = "src/overlay/05-perf-observe.js", "src/overlay/05-perf-patches.js", "src/overlay/05-perf-patch-registry.js", "src/overlay/05-resmon-zz-boot.js"
REG, SET, TT, STO = "src/overlay/05-resmon-registry.js", "src/overlay/05-resmon-settings.js", "src/overlay/05-resmon-tooltip.js", "src/overlay/05-resmon-store.js"
T_OB = ["overlay-perf-observe.test.cjs"]
T_VIS = ["overlay-visibility-throttle.test.cjs"]
T_LIFE = ["overlay-lifecycle.test.cjs"]
T_PAT = ["overlay-perf-patches.test.cjs"]
T_REG = ["overlay-resmon-registry.test.cjs"]
T_SET = ["overlay-resmon-settings.test.cjs"]
T_TT = ["overlay-resmon-tooltip.test.cjs"]
T_STO = ["overlay-resmon-store.test.cjs"]
T_EL = ["sysmon-electron.test.cjs"]
T_CL = ["sysmon-client.test.cjs"]
T_IR = ["inject-resmon.test.cjs"]
T_IS = ["inject-sysmon.test.cjs"]

MUTATIONS = [
    # ---------- 首轮漏网 15 条（重建）----------
    dict(id="K01", file=SET, tests=T_SET,
         old='      budgetMB: [20, 50, 100, 200].indexOf(Number(dg.logBudgetMB)) >= 0 ? Number(dg.logBudgetMB) : 50,',
         new='      budgetMB: Number(dg.logBudgetMB) || 50,'),
    dict(id="K01b", file=INJ, tests=T_IR,
         old='      if (total <= s.budgetMB * 1024 * 1024 && it.ageMs <= retentionMs) break;',
         new='      if (it.ageMs <= retentionMs) break;'),
    dict(id="K02", file=SET, tests=T_SET,
         old='return String(s == null ? "" : s).replace(/[^\\x20-\\x7e]/g, " ").trim().slice(0, 200);',
         new='return String(s == null ? "" : s).replace(/[^\\x20-\\x7e]/g, " ").trim();'),
    dict(id="K04", file=SET, tests=T_SET,
         old='      retentionDays: Math.min(30, Math.max(1, Math.round(Number(dg.retentionDays) || 14)))',
         new='      retentionDays: Math.max(1, Math.round(Number(dg.retentionDays) || 14))'),
    dict(id="K04b", file=REG, tests=T_REG,
         old='retentionDays: clamp(dg.retentionDays, 1, 30, dflt.diagnostics.retentionDays)',
         new='retentionDays: clamp(dg.retentionDays, 1, 365, dflt.diagnostics.retentionDays)'),
    dict(id="K05", file=SY, tests=T_CL,
         old='    if (isFinite(n) && n > 0) intervals[g] = clampInt(n, RC_GROUPS[g][0], RC_GROUPS[g][1], RC_GROUPS[g][2]);',
         new='    if (isFinite(n) && n > 0) intervals[g] = clampInt(n, RC_GROUPS[g][0], g === "sys" ? RC_GROUPS[g][1] : 999999999, RC_GROUPS[g][2]);'),
    dict(id="K06", file=SY, tests=T_CL,
         old='      if (n >= PROBE_TIMEOUT_LIMIT) probeState.blockedUntil.set(mount, Date.now() + PROBE_BLOCK_MS);',
         new=';'),
    dict(id="K07", file=SY, tests=T_CL,
         old='  if (Array.isArray(v)) return v.slice(0, 64).map((x) => rcClean(x, d + 1));',
         new='  if (Array.isArray(v)) return v.map((x) => rcClean(x, d + 1));'),
    dict(id="K08", file=SY, tests=T_CL,
         old='sample.retryMs = Math.min(Math.round(f.retryMs), 3600000);',
         new='sample.retryMs = Math.round(f.retryMs);'),
    dict(id="K09", file=SY, tests=T_CL,
         old='  const used = Math.min(total, (v.active + v.wired + v.compressor) * v.pageSize);',
         new='  const used = (v.active + v.wired + v.compressor) * v.pageSize;'),
    dict(id="K10", file=REG, tests=T_REG,
         old='clamp(tr.warnMs, 1, 4999, dflt.thresholds.warnMs)',
         new='clamp(tr.warnMs, 1, 10000, dflt.thresholds.warnMs)'),
    dict(id="K12", file=PREG, tests=T_PAT,
         old='        if (!own && zuPatchOwnWrap(cur)) own = true;   // 本插件历史包装（含已还原的旧 probe）不算外部\n',
         new=''),
    dict(id="K13", file=TT, tests=T_TT,
         old="    var main = '<span class=\"' + (view.cls ? \"zu-rc-\" + view.cls : \"\") + '\">' + zuRcEsc(view.full || view.text) + \"</span>\";",
         new="    var main = '<span class=\"' + (view.cls ? \"zu-rc-\" + view.cls : \"\") + '\">' + (view.full || view.text) + \"</span>\";"),
    dict(id="K14", file=REG, tests=T_REG,
         old='      var v = c.metrics && c.metrics[def.id] !== undefined ? c.metrics[def.id] : legacy && m[legacy] !== undefined ? m[legacy] : undefined;',
         new='      var v = legacy && m[legacy] !== undefined ? m[legacy] : c.metrics && c.metrics[def.id] !== undefined ? c.metrics[def.id] : undefined;'),
    dict(id="K15", file=INJ, tests=T_IR,
         old='timeoutMs >= 50 && timeoutMs <= 2000))',
         new='timeoutMs >= 0 && timeoutMs <= 2000))'),

    # ---------- 规则 21 对齐（观测链 / 采集拍 / 单链 / master 只读）----------
    dict(id="V01", file=OBS, tests=T_OB,
         old='  if (zuPerfDocHidden()) { s.hidden = true; s.rafLast = 0; return; }',
         new='  if (zuPerfDocHidden()) { s.hidden = true; s.rafLast = 0; zuPerfRafSchedule(); return; }'),
    dict(id="V02", file=OBS, tests=T_OB,
         old='  if (!zuPerfDocHidden()) {\n    try { zuPerfCollectTickBody(); } catch (e) { zuPerfBumpErr(e); }',
         new='  if (true) {\n    try { zuPerfCollectTickBody(); } catch (e) { zuPerfBumpErr(e); }'),
    dict(id="V03", file=OBS, tests=T_OB,
         old='    if (zuPerfS === s && !zuPerfRafHandle && !zuPerfDocHidden()) zuPerfRafSchedule();',
         new=';'),
    dict(id="V04", file=OBS, tests=T_OB + T_LIFE,
         old='  if (zuPerfRafHandle) return;   /* 单链独占：已挂帧不叠第二条。',
         new='  /* 单链独占：已挂帧不叠第二条。'),
    dict(id="V05", file=OBS, tests=T_OB,
         old='  if (!zuPerfRafHandle && !zuPerfDocHidden()) zuPerfRafSchedule();',
         new=';'),
    dict(id="V06", file=OBS, tests=T_OB,
         old='      if (zuPerfRafHandle === id) zuPerfRafHandle = 0;',
         new='      zuPerfRafHandle = 0;'),

    # ---------- 状态型补丁过验证门 / 冲突撤净 / 订阅登记顺序 ----------
    dict(id="P01", file=PATCH, tests=T_PAT,
         old='    if (!zuPatchDirectGate("adaptive")) { /* unverified：生效点只认 applied，状态即运行态 */ }\n    else if',
         new='    if (false) { }\n    else if'),
    dict(id="P02", file=PATCH, tests=T_PAT,
         old='    if (!zuPatchDirectGate("switchGuard")) { /* unverified：不挂探针、不进包装的换代保护分支 */ }\n    else if',
         new='    if (false) { }\n    else if'),
    dict(id="P03", file=PATCH, tests=T_PAT,
         old='    || (zuPatchWants("switchGuard") && zuPatchHostVerified("switchGuard"));',
         new='    || zuPatchWants("switchGuard");'),
    dict(id="P04", file=PATCH, tests=T_PAT,
         old='    zuPatchTeardownAll("external-conflict");\n    zuPatchStampAll("deferred", "external-conflict");\n    return;',
         new='    zuPatchStampAll("deferred", "external-conflict");\n    return;'),
    dict(id="P05", file=PATCH, tests=T_PAT,
         old='    ZU_PATCH_BGFLUSHERS.push(flushNow);\n    return function () {',
         new='    ZU_PATCH_BGFLUSHERS.push(flushNow);\n    ZU_PATCH_BGFLUSHERS.push(flushNow);\n    return function () {'),
    dict(id="P06", file=PATCH, tests=T_PAT,
         old='    var un = origSubscribe.call(self, wrapped);   /* 订阅成功才登记：宿主 store 的 subscribe 抛错时（flushNow 还没进清单）不留下永远退订不掉的清理项 */\n    ZU_PATCH_BGFLUSHERS.push(flushNow);\n',
         new='    ZU_PATCH_BGFLUSHERS.push(flushNow);\n    var un = origSubscribe.call(self, wrapped);\n'),

    # ---------- 主进程侧：库路径 / lstart / 内存 partial / 脱敏 / 临时文件 / 接线 ----------
    dict(id="M01", file=SY, tests=T_EL,
         old='    try { const v = injected(); if (typeof v === "string" && v) return v; } catch (e) { }',
         new=';'),
    dict(id="M02", file=SY, tests=T_EL,
         old='    if (k === "ZCODE_SESSION_DB_PATH" || k === "ZCODE_SESSION_DB") picked = String(env[k] == null ? "" : env[k]).trim();',
         new='    if ((k === "ZCODE_SESSION_DB_PATH" || k === "ZCODE_SESSION_DB") && !picked) picked = String(env[k] == null ? "" : env[k]).trim();'),
    dict(id="M03", file=SY, tests=T_EL,
         old='  if (picked) {\n    let cand = "";\n    if (picked.startsWith("~/"))',
         new='  if (true) {\n    let cand = "/leak/db.sqlite";\n    if (picked.startsWith("~/"))'),
    dict(id="M04", file=SY, tests=T_EL,
         old='    else if (picked.startsWith("/") || /^[a-z]:[\\\\/]/i.test(picked) || picked.startsWith("\\\\\\\\")) cand = picked;',
         new='    else cand = picked;'),
    dict(id="M05", file=SY, tests=T_EL,
         old='name: rcBaseName(split.comm), ident: split.ident });',
         new='name: rcBaseName(split.comm), ident: "" });'),
    dict(id="M06", file=SY, tests=T_EL,
         old='  return { state: "ok", quality: "partial", unit: "bytes", value: workingSet, values: { workingSet, privateBytes, procs, electronProcs: snap.electron.size, treeProcs },',
         new='  return { state: "ok", unit: "bytes", value: workingSet, values: { workingSet, privateBytes, procs, electronProcs: snap.electron.size, treeProcs },'),
    dict(id="M07", file=SY, tests=T_EL,
         old='  RC_EL.hostDbFile = opts && typeof opts.hostDbFile === "function" ? opts.hostDbFile : null;',
         new=';'),
    dict(id="I01", file=INJ, tests=T_IS,
         old='      hostDbFile: () => path.join(resolveHostDbDir(), "db.sqlite"),\n',
         new=''),
    dict(id="I02", file=INJ, tests=T_IR,
         old='|(^|[\\s"\'=(\\[:|])\\/[^\\s"\'<>|*?\\[\\]{}(),;:]+)/g;',
         new=')/g;'),
    dict(id="I03", file=INJ, tests=T_IR,
         old='    out += line.slice(last, m.index + lead.length) + RESMON_PATH_PLACEHOLDER;',
         new='    out += line.slice(last, m.index) + RESMON_PATH_PLACEHOLDER;'),
    dict(id="I04", file=INJ, tests=T_IR,
         old='        if (typeof st.mtimeMs === "number" && Date.now() - st.mtimeMs > RESMON_REPORT_TMP_MIN_AGE_MS) { try { fs.unlinkSync(path.join(dir, name)); } catch (e) { } }\n        continue;',
         new='        continue;'),
    dict(id="I05", file=INJ, tests=T_IR,
         old='Date.now() - st.mtimeMs > RESMON_REPORT_TMP_MIN_AGE_MS) { try { fs.unlinkSync',
         new='true) { try { fs.unlinkSync'),

    # ---------- 产物级（整源夹具读 overlay.js）与分片级同款变异 ----------
    dict(id="V01p", file="overlay.js", tests=T_VIS,
         old='  if (zuPerfDocHidden()) { s.hidden = true; s.rafLast = 0; return; }',
         new='  if (zuPerfDocHidden()) { s.hidden = true; s.rafLast = 0; zuPerfRafSchedule(); return; }'),
    dict(id="V02p", file="overlay.js", tests=T_VIS,
         old='  if (!zuPerfDocHidden()) {\n    try { zuPerfCollectTickBody(); } catch (e) { zuPerfBumpErr(e); }',
         new='  if (true) {\n    try { zuPerfCollectTickBody(); } catch (e) { zuPerfBumpErr(e); }'),
    dict(id="V03p", file="overlay.js", tests=T_VIS,
         old='    if (zuPerfS === s && !zuPerfRafHandle && !zuPerfDocHidden()) zuPerfRafSchedule();',
         new=';'),
    dict(id="V05p", file="overlay.js", tests=T_VIS,
         old='  if (!zuPerfRafHandle && !zuPerfDocHidden()) zuPerfRafSchedule();',
         new=';'),
    dict(id="V07p", file="overlay.js", tests=T_VIS,
         old='try { if (on !== undefined && typeof zuRcSetCfg === "function") zuRcSetCfg({ enabled: !!on }); } catch (e) { }',
         new='try { if (typeof zuRcSetCfg === "function") zuRcSetCfg({ enabled: !!on }); } catch (e) { }'),
    dict(id="K11p", file="overlay.js", tests=T_LIFE + T_VIS,
         old='function zuRcMasterOn() { try { var c = zuRcCfg(); return !!(c && c.enabled === true); } catch (e) { return false; } }',
         new='function zuRcMasterOn() { try { var c = zuRcCfg(); return true; } catch (e) { return false; } }'),

    # ---------- 三处句柄自删清单的契约 ----------
    dict(id="C01", file="src/overlay/03-deterministic-turns-and-verbs.js", tests=T_LIFE,
         old='      delete window.__zusagePaneScopes;\n', new=''),
    dict(id="C02", file=BOOT, tests=T_LIFE,
         old='              delete window.__zusagePaneScopes;\n', new=''),
    dict(id="C03", file=OBS, tests=T_LIFE,
         old='        delete window.__zusagePaneScopes;\n', new=''),

    # ---------- 视图标题跟随语言 ----------
    dict(id="S01", file=STO, tests=T_STO,
         old='t(sd.zh, sd.en || sd.zh) + ": " + (out.full || out.text)', new='sd.zh + ": " + (out.full || out.text)'),
    dict(id="S01b", file=STO, tests=T_STO,
         old='var name = def ? t(def.zh, def.en) : id;', new='var name = def ? def.zh : id;'),

    # ---------- 单拍抛错不杀链 ----------
    dict(id="X01", file=OBS, tests=T_OB,
         old='        if (gen === zuPerfRafGen && zuPerfS) zuPerfRafSchedule();\n', new=''),
    dict(id="X02", file=OBS, tests=T_OB,
         old='  if (zuPerfS !== s || s.collectTimer) return;\n  s.collectTimer = setTimeout(zuPerfCollectTick, s.opts.collectSec * 1000);\n}',
         new='}'),
]
