# 发布前检查
- 本文件检查在发布 worktree 根目录执行且只读。

## 阶段 A 只读核查分工
主 agent 改完三处 manifest 版本并完成 build/verify 后，派发 3–4 路只读 subagent（子代理 4 拆分时至多 5），不往发布 worktree 写任何字节。派发节奏见 SKILL.md「多 Subagent 派发策略」。

- 子代理1 运行环境纪律：PYTHONDONTWRITEBYTECODE=1 与 python3 -B，或 clone --no-hardlinks 到临时目录（克隆缺未提交版本改动，须先拷入目标文件再测）。
- 子代理2：VERSION 台账严格递增校验、历史正式 tag 的 release_unpack.py 校验候选 ZIP、PREV_TAG..TARGET 冷文件 diff 出重启结论。
- 子代理3：按 update-log-delivery.md §1–§5 核查 plugin-release.cjs/plugin-updater.cjs/inject-main.cjs/overlay.js 的日志消费实现与测试覆盖。
- 子代理4：按 release-notes.md 盘点 PREV_TAG..TARGET 提交/PR、核实素材真伪、产无句号白话草稿，主 agent 定稿。

## VERSION 代际检查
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

- 台账须按合入时间线严格递增且末项等于 VERSION；标签仅整数号或单层点分热修号，不接受字母后缀。
- 格式无效、缺项、乱序或重复时检查返回非零退出码；源码只允许一次 VERSION 赋值。
- 运行内嵌 Python 脚本核对 VERSION 台账：单次赋值、单 var 声明、带台账注释、格式、递增、末项一致，失败非零退出。
- 撞号/乱序修复：在 src/overlay/06-instance-dom-and-styles.js 重排后跑 sync_plugin.py 重建，并同步所有断言该代际号的测试。

## 升级链验证
tag 列表写字面量（zsh 不会拆分未加引号的变量），`vLAST` 换成上一个正式 tag，其间发过版的 tag 一并加入：

```bash
OUT=/new/artifact-directory          # build 的输出目录
FAIL=0
for PREV in vOLDER1 vOLDER2 vLAST; do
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

- 循环变量须写成 `${PREV}`：zsh 会把 `$PREV:release_unpack.py` 里的 `:r` 当作路径修饰符吞掉，得到空文件。
- build 后发布前用历史 tag 解包器（v1.4.0、v1.4.5、vLAST）各校验一次；任何一版拒绝或取不到都不得发布。

## 重启要求
```bash
git diff --name-only PREV_TAG..TARGET -- inject-main.cjs main-supervisor.cjs domain-git.cjs domain-turn-text.cjs domain-release-notes.cjs domain-usage-detail.cjs domain-project-icons.cjs domain-market-settings.cjs domain-stats-pump.cjs domain-resmon.cjs domain-enhance.cjs domain-quota-detail.cjs domain-settings.cjs domain-sysmon.cjs domain-supporters.cjs domain-performance.cjs domain-theme.cjs account-core.cjs account-quota.cjs account-remote.cjs plugin-updater.cjs plugin-release.cjs plugin-storage.cjs quota-client.cjs model-puller.cjs engine-patch.cjs sysmon-client.cjs python-runtime.cjs pet-library.cjs mobile-relay.cjs fastfetch-manager.cjs theme-contract.cjs theme-json.cjs theme-store.cjs theme-store-worker.py theme-trust.cjs renderer_bridge.py patch_install.py pending_zip_patch.py
```

无输出：不例行追加重启声明；确需写「无需重启」时，按 [install-release.md §8](../../../../docs/rules/install-release.md) 核实实际加载路径。

- 只改热文件时，对显式关闭热重载的用户同样要在相关条目补重启句，不能写「无需重启」。
- 有输出时心里分两档：inject-main.cjs、main-supervisor.cjs、account-*.cjs 与安装链文件是真冷（所有人都要重启）；只出现热换子模块与 domain-*.cjs 时，运行中的版本已带热换／监督核的用户零重启，旧版本用户仍要重启——重启句照写。
