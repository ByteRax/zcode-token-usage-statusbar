# 发布前检查

在发布 worktree 根目录执行，只读。

## VERSION 代际检查

`overlay.js` 里 `var VERSION = "vNN";` 同一行的注释是代际台账（`// vA … → vB …`，热修可用 `v99.1` 这样的小数号）。要求台账按合入时间线严格递增、末项等于 `VERSION`；标签须完整符合整数号或单层点分热修号，不接受 `v99b` 等字母后缀。格式无效、缺项、乱序或重复时检查必须返回非零退出码。台账项用 `→ vNN` 分隔；说明正文内部的箭头保持 `tok→token`、`6→24` 这类无空白格式，避免与条目分隔混淆。源码只允许一次 `VERSION` 赋值。并行线各自递增会出现「同号不同义」，热修条目也可能被插到台账最前面，发版前必须发现。根 `overlay.js` 与插件副本是否一致由 `python3 sync_plugin.py --check` 负责，这里只查根文件：

```bash
python3 -B - <<'PY'
import re


def fail(reason):
    print("VERSION 台账检查失败：" + reason)
    raise SystemExit(1)


try:
    with open("overlay.js", encoding="utf-8") as source:
        text = source.read()
except (OSError, UnicodeError) as error:
    fail("无法读取 overlay.js：" + str(error))
if len(re.findall(r"\bVERSION\s*=(?!=)", text)) != 1:
    fail("必须恰好有一次 VERSION 赋值")
lines = [line for line in text.splitlines() if re.match(r"\s*var\s+VERSION\b", line)]
if len(lines) != 1:
    fail("必须恰好有一个 var VERSION 声明")
match = re.fullmatch(r'\s*var\s+VERSION\s*=\s*"([^"]*)"\s*;\s*//\s*(.*)', lines[0])
if not match:
    fail("VERSION 声明须带同一行的台账注释")
cur, ledger = match.groups()
version = r"v[0-9]+(?:\.[0-9]+)?"
if not re.fullmatch(version, cur):
    fail("VERSION 格式无效：" + cur)
if not ledger.startswith("v"):
    fail("台账为空或缺少首项版本")
entries = re.split(r"→(?=\s|[vV]|$)", ledger)
items = []
for entry in entries:
    label = re.match(r"\s*(v[^\s（(→]*)", entry)
    if not label or not re.fullmatch(version, label.group(1)):
        fail("台账项缺少有效版本：" + entry.strip())
    items.append(label.group(1))
key = lambda item: tuple(int(part) for part in item[1:].split("."))
bad = [(a, b) for a, b in zip(items, items[1:]) if key(a) >= key(b)]
if bad:
    fail("；".join("%s 之后出现 %s" % pair for pair in bad[:3]))
if items[-1] != cur:
    fail("末项 %s 不等于 VERSION %s" % (items[-1], cur))
print("VERSION=%s 链长=%d OK" % (cur, len(items)))
PY
```

发现撞号或乱序：按合入时间线在 `src/overlay/06-instance-dom-and-styles.js` 重排（例如把前置的 `v99.1` 条目移到 `v99` 与 `v100` 之间），再运行 `python3 sync_plugin.py` 自动拼接生成根 `overlay.js` 并同步插件副本（切勿只改根 `overlay.js`，否则下次 `sync_plugin.py` 会被分片覆盖），并同步所有断言该代际号的测试。

## 升级链验证

在野旧版本用**自带的** `release_unpack.py` 校验下载的新 ZIP。包内文件集变化而两份 manifest 没声明 `packageLayout`，旧解包器会按自己的历史文件集精确比对而拒绝：v1.4.4 与 v1.5.0 各新增了包内文件却未声明，致使 ≤1.4.5 的在野版本无法升级到 v1.5.0。`build` 与 `sync_plugin.py --verify-manifests` 现在会拦声明漂移，但解包器兼容性仍须实测。

`build` 之后、发布之前，在项目 worktree 里用历史 tag 的解包器各校验一次，**任何一版拒绝或取不到都不得发布**。tag 列表写字面量（zsh 不会拆分未加引号的变量），`vLAST` 换成上一个正式 tag，其间发过版的 tag 一并加入：

```bash
OUT=/new/artifact-directory          # build 的输出目录
FAIL=0
for PREV in v1.4.0 v1.4.5 vLAST; do
  U=$(mktemp -d)
  if git show "${PREV}:release_unpack.py" > "$U/unpack.py" \
     && python3 -B "$U/unpack.py" --archive "$OUT/zcode-token-usage-statusbar-vX.Y.Z.zip" --manifest "$OUT/release-manifest.json" \
          --repository OWNER/REPO --version X.Y.Z --output "$U/out" >"$U/log" 2>&1; then
    echo "${PREV} 解包器：通过"
  else
    echo "${PREV} 解包器：拒绝或无法取得（$(tail -1 "$U/log" 2>/dev/null | cut -c1-80)）"; FAIL=1
  fi
  rm -rf "$U"
done
[ "$FAIL" = 0 ] && echo "升级链验证：全部通过" || { echo "升级链验证：失败，禁止发布"; false; }
```

- 变量必须写成 `${PREV}`：zsh 会把 `$PREV:release_unpack.py` 里的 `:r` 当作路径修饰符吞掉，得到空文件。
- `git show` 失败（tag 写错、忘改 `vLAST`）会走「拒绝或无法取得」分支并置 `FAIL=1`，不会假通过；最后一行以非零退出码结束，不必只靠读文本判定。
- `--output` 必须是尚不存在的目录，所以用 `$U/out`。
- v1.4.0 是最早含 `packageLayout` 宽松分支的在野解包器，v1.4.5 是 1.4 线末版。
- 发布并推送渠道之后，对**真实下载的资产**再跑一遍同样的循环（`OUT` 换成下载目录）。

## 重启要求

主进程加载的冷文件变更后，旧版主进程（或涉及 `inject-main.cjs` 自身变更时全部版本）必须完全退出 ZCode 再启动，更新说明必须写明。权威清单是 `overlay_install.py` 的 `cold_files` 与 `plugin-updater.cjs` 的 `cold` 判定（两处清单由 `sync_plugin.py` 的 `check_manifests` 与它的 `COLD_FILES` 对齐，清单不在这里抄一份；注：已运行新版 `inject-main.cjs` 的客户端可通过 `hotReloadMainModules` 热换除 `inject-main.cjs` 外的其余子模块，但面向在野跨版本升级用户仍须按该清单提示重启）。改写 `app.asar` 的注入/渲染端桥文件或 macOS 待更新包补丁同样需要完全重启。用上一正式 tag 到发布提交的 diff 判定，不凭印象：

```bash
git diff --name-only PREV_TAG..TARGET -- inject-main.cjs account-core.cjs account-quota.cjs account-remote.cjs plugin-updater.cjs plugin-release.cjs plugin-storage.cjs quota-client.cjs model-puller.cjs engine-patch.cjs sysmon-client.cjs python-runtime.cjs pet-library.cjs mobile-relay.cjs fastfetch-manager.cjs renderer_bridge.py patch_install.py pending_zip_patch.py
```

命令清单 = `sync_plugin.py` 的 `COLD_FILES` + `RESTART_HASH_FILES` 的条件项 + 三个改写 asar / 待更新包的 Python 文件（`renderer_bridge.py`、`patch_install.py`、`pending_zip_patch.py`）。条件项 `mobile-relay.cjs`、`fastfetch-manager.cjs` 只在用户显式 `hot_reload:false` 时才算冷文件；`overlay.js`、`zusage.py` 是热文件，不在此列。这条示例命令由 `tests/test_plugin_package.py` 的 `ColdFileDocTests` 对照上面两个集合钉住：改了 `COLD_FILES` 或 `RESTART_HASH_FILES`，测试会要求同步改它。

用户在配置里显式写了 `hot_reload: false` 时，`overlay.js`、`zusage.py`、`mobile-relay.cjs`、`fastfetch-manager.cjs` 也按冷文件处理（`plugin-updater.cjs`、`overlay_install.py` 在该开关为 false 时把它们并入冷文件清单，见 `docs/user-guide.md` 的热更新说明）：只改了这些文件时，对这类用户同样要在相关条目末尾用逗号或分号补「更新后请完全退出 ZCode 再打开」，不能写「无需重启」。

有输出：在相关新功能或修复条目末尾用逗号或分号补「更新后请完全退出 ZCode 再打开」，涉及托盘时注明从托盘退出；不另设「安装与升级注意」章节。只关窗口、刷新页面或重开会话无效。无输出：不例行追加重启声明；确需写「无需重启」时，仍须按 `AGENTS.md` §3 核实实际加载路径。
