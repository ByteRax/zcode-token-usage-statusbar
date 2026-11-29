#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""resmon_fixture_shots.py —— 资源中心夹具级视觉证据（QA 用，非分发清单成员）。

真机 CDP 验收脚本（resmon_live_accept.cjs）需要操作用户正在使用的窗口；不便操作时用本脚本在
无头 Chrome 里渲染 QA 宿主复刻页（tests/speed-tooltip-host/host.html，原文加载工作树 overlay.js），
按场景切皮肤 / 主题 / Tooltip 页签 / 设置子页并截图。**这是夹具证据，不是真机证据**：
- 页面是 composer 复刻 + 本脚本注入的 48px 顶栏壳，不是真实 ZCode 窗口；
- 帧数据由 --samples 指定的 JSON 提供（默认取自真机 store 的一次只读导出，数值真实但不是实时采样）；
- Electron 主进程动作（resmon-*）在夹具里不可达，相关 UI 按「不可用」降级呈现。

依赖：带 Playwright 的 Python 与本机 Chrome（`chromium.launch(channel="chrome")`）。
用法：python3.13 scripts/resmon_fixture_shots.py [--samples live-samples.json] [--out <目录>] [--only id,id]
"""
import argparse
import json
import pathlib
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
HEADER_JS = r"""
(function () {
  if (document.querySelector('header[data-testid="workspace-header"]')) return true;
  /* 结构对照真实宿主：header > div(行) > div(标题) + div(右侧操作组，内含 button)——顶栏组件插在操作组最前 */
  var h = document.createElement('header');
  h.setAttribute('data-testid', 'workspace-header');
  h.style.cssText = 'height:48px;box-sizing:border-box;padding:8px;-webkit-app-region:drag;flex:none;' +
    'border-bottom:1px solid var(--color-border,rgba(255,255,255,.08))';
  var row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;gap:8px;height:32px;padding-left:232px';   /* 对照真实宿主：标题簇前有 232px 左侧区域 */
  var title = document.createElement('div');
  title.style.cssText = 'flex:1 1 auto;min-width:0;font-size:14px;color:var(--color-foreground-subtle,#9ca3af);white-space:nowrap;overflow:hidden';
  title.textContent = '会话标题占位';
  var group = document.createElement('div');
  group.style.cssText = 'flex:none;display:flex;align-items:center;gap:8px';
  for (var i = 0; i < 3; i++) {
    var btn = document.createElement('button');
    btn.style.cssText = 'width:28px;height:28px;border-radius:6px;border:0;background:var(--color-surface-3,rgba(255,255,255,.1))';
    btn.setAttribute('aria-label', '宿主按钮 ' + (i + 1));
    group.appendChild(btn);
  }
  row.appendChild(title); row.appendChild(group); h.appendChild(row);
  document.body.insertBefore(h, document.body.firstChild);
  return true;
})()
"""
ALL_ON = {"diskIo": True, "gpu": True, "temperature": True, "battery": True, "processes": True, "uptime": True, "performance": True}


def build_frame(samples, seq):
    now = int(time.time() * 1000)
    s = {}
    for key, x in samples.items():
        s[key] = dict(x, sampledAt=now)
    return {
        "v": 1, "ts": now,
        "cpu": {"state": "ok", "pct": 9.7, "cores": 14, "load": [1.82, 2.56, 2.89], "sampledAt": now},
        "mem": {"state": "ok", "total": 51539607552, "used": 32091848704, "avail": 19447758000, "pct": 62.3,
                "wired": 41606840000, "swap_total": 0, "swap_used": 0, "sampledAt": now},
        "disk": {"state": "ok", "sampledAt": now, "vols": [
            {"id": "/", "name": "Macintosh HD", "mount": "/", "role": "system", "total": 994662586368, "used": 420000000000,
             "avail": 500000000000, "free_pct": 50.3},
            {"id": "/System/Volumes/Data", "name": "Data", "mount": "/System/Volumes/Data", "role": "project",
             "total": 994662586368, "used": 420000000000, "avail": 500000000000, "free_pct": 50.3}], "projects": []},
        "v2": {"v": 2, "gen": 1, "seq": seq, "ts": now, "caps": {}, "s": s},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True, help="真机 store 的一次只读导出（key → sample）")
    ap.add_argument("--out", default=str(ROOT / "specs" / "zcode-resource-performance-kit" / "evidence" / "accept-fixture"))
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    raw = json.loads(pathlib.Path(args.samples).read_text(encoding="utf-8"))
    samples = json.loads(raw) if isinstance(raw, str) else raw   # cdp_eval 的输出是再包一层的字符串
    only = set(x for x in args.only.split(",") if x)
    out = pathlib.Path(args.out)
    (out / "shots").mkdir(parents=True, exist_ok=True)

    host = (ROOT / "tests" / "speed-tooltip-host" / "host.html").read_text(encoding="utf-8")
    page_path = pathlib.Path(tempfile.mkdtemp(prefix="rc-fixture-")) / "host.html"
    page_path.write_text(host.replace("__OVERLAY_URL__", (ROOT / "overlay.js").as_uri()), encoding="utf-8")

    from playwright.sync_api import sync_playwright
    results, errors = [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        ctx = browser.new_context(viewport={"width": 1481, "height": 900}, device_scale_factor=2)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)[:200]))
        page.on("console", lambda m: errors.append("console.error: " + m.text[:200]) if m.type == "error" else None)
        page.add_init_script(
            "localStorage.setItem('zusage3.show', JSON.stringify({win:1,turn:1,today:1,sub:1,tools:1,git:1,proj:1,subRate:1,wfChip:1,sysmon:1}));")
        page.goto(page_path.as_uri())
        page.wait_for_function("!!window.__zusageRc", timeout=15000)
        page.evaluate(HEADER_JS)
        seq = [0]

        def feed():
            seq[0] += 1
            page.evaluate("(f) => window.__zusageSysmon(f)", build_frame(samples, seq[0]))

        def settle(ms=900):
            page.wait_for_timeout(ms)

        def shot(name, selector, title):
            if only and name not in only:
                return
            feed(); settle()
            try:
                loc = page.locator(selector).first
                loc.wait_for(state="visible", timeout=5000)
                loc.screenshot(path=str(out / "shots" / (name + ".png")))
                rec = {"id": name, "title": title, "status": "PASS", "file": "shots/" + name + ".png"}
                if selector == HEADER:   # 顶栏场景另存组件本身的特写，便于与设计图逐像素对照
                    try:
                        page.locator(".zu-rc-root").first.screenshot(path=str(out / "shots" / (name + "-root.png")))
                        rec["file"] = "shots/" + name + "-root.png"
                    except Exception as exc:
                        rec["note"] = "组件特写未取到：" + str(exc)[:80]
                results.append(rec)
            except Exception as exc:
                results.append({"id": name, "title": title, "status": "FAIL", "reason": str(exc)[:200]})

        def cfg(patch):
            r = page.evaluate("(p) => window.__zusageRc.setCfg(p)", patch)
            if not (isinstance(r, dict) and r.get("ok") is True):   # 被拒绝的配置不落盘：后面的截图不能冒充「已生效配置」的证据
                results.append({"id": "cfg-" + ",".join(sorted(patch)), "title": "setCfg " + json.dumps(patch, ensure_ascii=False),
                                "status": "FAIL", "reason": "setCfg 被拒绝：" + str(r)[:160]})
            settle()

        # 资源中心总开关 cfg.enabled（2026-11-29 起与状态条「系统状态」格的开关 zusage3.show.sysmon 分开）：默认关，夹具里打开
        cfg({"enabled": True})
        HEADER = 'header[data-testid="workspace-header"]'
        tip_page = 'html.dark.theme-zai-dark' in host  # 默认主题 zai-dark
        shot("topbar-C-default-dark", HEADER, "顶部组件 皮肤 C（默认指标，深色）")
        cfg({"metrics": ALL_ON})
        shot("topbar-C-all-dark", HEADER, "顶部组件 皮肤 C（全部指标，深色）")
        cfg({"skin": "A"})
        shot("topbar-A-all-dark", HEADER, "顶部组件 皮肤 A（全部指标，深色）")
        cfg({"skin": "B"})
        shot("topbar-B-all-dark", HEADER, "顶部组件 皮肤 B（全部指标，深色）")
        cfg({"skin": "C"})
        page.evaluate("window.__zuSetTheme('light')"); settle()
        shot("topbar-C-all-light", HEADER, "顶部组件 皮肤 C（全部指标，浅色）")
        page.evaluate("window.__zuSetTheme('dark')"); settle()
        page.set_viewport_size({"width": 800, "height": 900}); settle(1200)
        shot("topbar-C-all-narrow800", HEADER, "顶部组件 皮肤 C（800px 窄宽）")
        page.set_viewport_size({"width": 1481, "height": 900}); settle(1200)
        # 2026-11-29：没有「展示位置」——顶栏与状态条「系统状态」格是两套独立开关，夹具里两者都开着
        shot("parallel-statusbar-cell", '.it[data-zu-key="sysmon"], .zu-sysm', "两套并行：状态条「系统状态」格（顶栏同时在）")
        for tab in ("overview", "system", "electron", "plugin", "performance", "diagnostics"):
            if only and ("tip-" + tab) not in only:
                continue
            feed(); settle()
            page.evaluate("(t) => window.__zusageRc.tip('.zu-rc-root', t, '', true)", tab)
            settle(600)
            try:
                page.locator(".zu-rc-tip").first.screenshot(path=str(out / "shots" / ("tip-" + tab + ".png")))
                results.append({"id": "tip-" + tab, "title": "Tooltip " + tab, "status": "PASS", "file": "shots/tip-" + tab + ".png"})
            except Exception as exc:
                results.append({"id": "tip-" + tab, "title": "Tooltip " + tab, "status": "FAIL", "reason": str(exc)[:200]})
            page.evaluate("window.__zusageRc.tipHide()"); settle(300)
        if not only or "tip-overview-light" in only:
            feed(); page.evaluate("window.__zuSetTheme('light'); window.__zusageRc.tip('.zu-rc-root', 'overview', '', true)"); settle(700)
            try:
                page.locator(".zu-rc-tip").first.screenshot(path=str(out / "shots" / "tip-overview-light.png"))
                results.append({"id": "tip-overview-light", "title": "Tooltip 总览（浅色）", "status": "PASS", "file": "shots/tip-overview-light.png"})
            except Exception as exc:
                results.append({"id": "tip-overview-light", "title": "Tooltip 总览（浅色）", "status": "FAIL", "reason": str(exc)[:200]})
            page.evaluate("window.__zusageRc.tipHide(); window.__zuSetTheme('dark')"); settle(300)
        # 设置面板：齿轮 → 资源与性能中心分区 → 五个子 Tab
        feed(); settle()
        page.evaluate("window.__zusageRc.tipHide()")
        page.locator(".zu-gear").first.click(); settle(700)
        page.evaluate("document.querySelector('.zu-navitem[data-sec=\"resmon\"]').click()"); settle(900)
        PANEL = ".zusage-panel"
        for sub in ("display", "resources", "observe", "optimize", "maintenance"):
            if only and ("settings-" + sub) not in only:
                continue
            try:
                page.evaluate("(s) => document.querySelector('[data-zu-rc-tab=\"' + s + '\"]').click()", sub)
                settle(700)
                page.locator(PANEL).first.screenshot(path=str(out / "shots" / ("settings-" + sub + ".png")))
                results.append({"id": "settings-" + sub, "title": "设置页 " + sub, "status": "PASS", "file": "shots/settings-" + sub + ".png"})
            except Exception as exc:
                results.append({"id": "settings-" + sub, "title": "设置页 " + sub, "status": "FAIL", "reason": str(exc)[:200]})
        browser.close()

    summary = {"kind": "fixture（无头 Chrome 158 + QA composer 复刻页 + 注入顶栏壳；overlay.js 为工作树原文；帧数据为真机 store 只读导出，非实时）",
               "overlayBytes": (ROOT / "overlay.js").stat().st_size, "samples": len(samples), "results": results, "errors": errors[:30], "errorCount": len(errors)}
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    counts = {}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    print(json.dumps({"counts": counts, "consoleErrors": len(errors), "out": str(out.relative_to(ROOT))}, ensure_ascii=False))
    return 0 if counts.get("FAIL", 0) == 0 and not errors else 1


if __name__ == "__main__":
    sys.exit(main())
