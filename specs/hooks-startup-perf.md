# Hooks 启动与稳态延迟优化

## 背景与问题

实测 ZCode 桌面版（Windows，约 370 MB `app.asar`）上，新会话首条消息的 `SessionStart` hook 与每条消息的 `UserPromptSubmit` hook 存在显著固定延迟：

1. `hooks/session-start.py` 与 `hooks/prompt-submit.py` 每次仅为判断宿主客户端是否为 `zcode` 而 `import zusage`，连带加载 `wb_usage`、`token_pricing`、`urllib.request`、`http.client`、`ssl` 等模块（实测 ~450 ms/次）。
2. `token_rate.py` 顶层 `import token_pricing`（实测 ~81 ms/次），但两个 hook 仅调用 `write_session_state` / `query_latest` / `format_line`，并不使用费用计算。
3. Windows 上客户端运行中持有 `app.asar` 且已有可复用待替换包（pending 态）时，`patch_install._install()` 仍进入 `_replace_pending()` 对来源归档与待替换包各算一遍整包 SHA-256（370 MB × 2 ≈ 2.9 s），紧接着 `os.replace` 必然因文件占用失败。
4. 稳态 `SessionStart` 每次重复打开同一份未变化的 `app.asar` 三次（`resolve_paths` → `is_zcode_asar`、`_archive_snapshot`、`ensure_archive_patches` → `renderer_bridge._inspect_deploy`），并多次用 `dict(iter_files(header))` 展开全部数万个文件节点。

## 产品规则与安全边界

本规格采取**治本优化 + 仅限只读归档事实的 stat 级缓存**，不采用「外层整块跳过 `run_hook()`」方案：

1. **绝不跳过任何副作用与自愈契约**：每次 `SessionStart` 仍必须执行 `sync_runtime()`（热修保护与文件同步）、`dedupe_legacy_mcp()`、`start_auto_update()`（含未适配时的 `force=True`）、`optout` / Zero-Patch 判定、`save_runtime_config()`、`write_session_state()`、`_revive_orphan_pending()`（孤儿待收尾包监控复活）与经 `overlay_install._atomic_write` 写入 `plugin-session-start.json`。
2. **不改写 `hooks/hooks.json`**：保留 `zcode-python → python3 → python → py -3` 跨平台/跨机器回退链（`specs/hook-interpreter-guard.md`），不硬编码机器相关解释器绝对路径。
3. **不弱化替换前整包验包**：凡真正执行 `os.replace(TMP, ASAR)` 的路径（客户端退出后、`finalize_tmp`、POSIX、Windows 上未被锁定的归档），替换前仍 100% 对来源归档与待替换包做整包 SHA-256 与结构自检（`specs/asar-single-transaction.md`）。

## 行为与接口契约

### 1. Hook 轻量宿主判定（`hooks/session-start.py`、`hooks/prompt-submit.py`）

- 状态所有者：各 hook 入口在 Python 3.8 版本门之后内联 `_is_zcode_agent()`（不新增共享模块，遵守 `specs/hook-interpreter-guard.md`）。
- 判定顺序与 `zusage.detect_agent()` 严格等价，且**不复制别名表**：
  1. 若 `"zusage"` 已加载于 `sys.modules`（非 `None`，兼容测试桩与已导入场景），直接返回 `sys.modules["zusage"].detect_agent() == sys.modules["zusage"].AGENT_ZCODE`。
  2. 当 `ZUSAGE_AGENT` 为空（strip 后为空）时：
     - `CODEBUDDY_PLUGIN_ROOT`（strip 非空）→ `False`（WorkBuddy）；
     - `ZCODE_PLUGIN_ROOT`（strip 非空）→ `True`（ZCode）。
  3. 当 `ZUSAGE_AGENT` 非空（涵盖全部别名、大小写、未知值回退与未来新宿主）或两个插件根变量都缺失时，沿用 `import zusage; zusage.detect_agent() == zusage.AGENT_ZCODE`。
- 任何异常按 `True`（ZCode）回退，`session-start.py` 保留既有 stderr 诊断日志。

### 2. `token_rate.py` 懒加载 `token_pricing`

- 状态所有者：`token_rate.py`（根正本，经 `sync_plugin.py` 同步插件副本）。
- 模块级 `_pricing` 以内部哨兵 `_PRICING_UNSET` 初始化；仅在 `_money`、`_pricing_configure_for_cost`、`_turn_cost` 通过 `_load_pricing()` 按需首次 `import token_pricing` 并缓存结果（`ImportError` 缓存为 `None`）。
- 外部直接覆盖/monkeypatch `token_rate._pricing`（含赋值为替身对象或 `None`）优先于懒加载，保持既有测试接缝不变。

### 3. Windows 占用早退与归档定向节点查找（`patch_install.py`）

- 状态所有者：`patch_install.py`（根正本，经 `sync_plugin.py` 同步插件副本）。
- `_win_asar_in_use(path)`（Windows 专属）：调用 `ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW` 以 `DELETE (0x00010000)` 权限与全共享标志（`FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`）`OPEN_EXISTING` 方式探测目标文件：
  - 仅在返回 `INVALID_HANDLE_VALUE` 且 `ctypes.get_last_error() == 32`（`ERROR_SHARING_VIOLATION`）时返回 `True`；
  - 打开成功立即 `CloseHandle` 并返回 `False`；
  - 非 Windows、句柄为无效/其它错误码（如 `ERROR_ACCESS_DENIED`）或任何异常一律保守返回 `False`。
- 在 `_install()` 的 `if client_running():` 分支内：仅当 `IS_WIN and reuse_pending and _win_asar_in_use(ASAR)` 同时成立时，跳过注定因共享冲突失败的 `_replace_pending()`，打印复用提示与手动收尾命令，**照常调用 `launch_monitor(time.time())`** 并返回 `False`。
- 新增 `_lookup_node(header, path)` 沿 header 目录树直接定位单文件路径节点（找不到或命中带 `"files"` 的目录节点返回 `None`），供 `entry_bytes_of` 与 `_archive_snapshot` 定位 `/out/main/index.js`、`/package.json` 及两个 `.map` 路径，替代 `dict(iter_files(header))` 的全表展开；找不到入口时保持抛 `KeyError`。

### 4. 只读归档检验缓存（`plugins/zcode-token-usage-statusbar/overlay_install.py`）

- 状态所有者：`overlay_install.py`，缓存文件落 `runtime / ".plugin-asar-cache.json"`，经 `runtime_lock.bounded_mkstemp` 与 `_replace_retrying` / `_unlink_retrying`（带 `getattr` 回退 `os.replace` / `os.unlink`）原子写入与删除，防范 Windows 并发读者导致的替换/删除拒绝，不进分发清单。
- 缓存键（全部逐值相等才算命中）：
  - `asar`：规范化绝对路径 `str(Path(asar).resolve())`
  - `stamp`：`pi.file_stamp(asar)`（必须是包含整数 `size`/`mtime_ns`/`dev`/`ino` 的 dict，POSIX 另含 `ctime_ns`；替身返回非合规形态或读失败时不读不写缓存）
  - `pluginRoot`：`str(PLUGIN_ROOT.resolve())`
  - `pluginVersion`：`plugin_version()`（兼容仅含 `.claude-plugin` 副本；空串或读取失败时返回 `None` 禁用缓存）
  - `injectLine`：`pi.INJECT_LINE`（精确绑定运行目录与 loader 格式）
  - `relayGen`：`getattr(pi, "UPLINK_GENERATION", None)`
  - `patchers`：`PLUGIN_ROOT` 下 `patch_install.py` 与 `renderer_bridge.py` 各自的 `[size, mtime_ns]`（本地目录市场或热修规则未升版本号时自动失效）
- TTL：`0 <= time.time() - at <= 86400.0`（24 小时，时钟回拨或非有限数值均判未命中）。
- 仅对**已证实的 ZCode 归档**（`package.json` 的 `name` 含 `zcode`）写入缓存（`isZcode` 恒为 `True`，绝不缓存 `isZcode: False`），覆盖两种只读事实：
  1. `isZcode: True` + `hostBuild`（`str` 或 `None`）：供 `resolve_paths()` 生产候选路径（非 `ZUSAGE_PLUGIN_ASAR`）在命中同路径同 `stamp` 时免重读 `package.json`。
  2. `patchesPresent: True`：仅在 `run_hook()` 完整路径确认已证实为 ZCode 归档且 `st is True`、`bridge.status == "present"`、`mobileRelay.status == "present"` 且磁盘无任何待替换产物（`TMP` / `TMP_META` 均不存在且非 symlink）时写入。
- 稳态命中守卫：`run_hook()` 仅在 `cached.patchesPresent is True` 且无任何待替换产物时跳过 `_archive_snapshot` 与 `ensure_archive_patches`；`sync_runtime`、`dedupe_legacy_mcp`、`start_auto_update`、`optout`、`save_runtime_config`、`_revive_orphan_pending` 与 `LAST_DIAG` 全部照常执行。
- 清理与 Zero-Patch 边界：
  - `optout` 模式下不新写缓存文件（维持 Zero-Patch 零额外运行目录写入语义）；
  - 完整路径判定非稳态全就绪（如 `st is None`、非 ZCode 归档、`bridge != "present"`、`mobile != "present"`、存在 pending 产物）且不是已证实 ZCode 归档的 `st is False` 记录时清除旧缓存；CLI `install`/`remove` 主动清除旧缓存；
  - 缓存读写任何异常静默忽略，自动退回完整路径。

## 验收

| 场景 | 预期 | 验证 |
| --- | --- | --- |
| `prompt-submit.py` / `session-start.py` 宿主判定 | 与 `zusage.detect_agent()` 全组合逐值一致（含 `ZUSAGE_AGENT` 优先级与别名、插件根变量、manifest 目录、未知值回退），冷启动子进程不导入 `zusage` 与 `token_pricing`；注入 `sys.modules["zusage"]` 替身时仍走替身 | `tests/test_hooks_startup_perf.py`、`tests/test_agent_policy.py`、`tests/test_zero_patch_mode.py`、`tests/test_hook_interpreter_guard.py` |
| `token_rate.py` 懒加载 | 导入 `token_rate` 及执行 `write_session_state` / `query_latest` / `format_line` 不导入 `token_pricing`；执行 `query_turn` 时按需加载并正常算费；patch `_pricing` 仍生效 | `tests/test_hooks_startup_perf.py`、`tests/test_token_rate.py` |
| Windows pending 态共享占用早退 | `IS_WIN` + `reuse_pending` + `client_running()` + `_win_asar_in_use=True` 时不调用 `source_fingerprint`、仍调用 `launch_monitor`、返回 `False`；`_win_asar_in_use=False`（未占用/非 Windows/ACL 错误）时仍走 `_replace_pending` 完整验包；真机 Windows 上用已打开句柄验证 `_win_asar_in_use` 返回 `True`、关句柄后返回 `False` | `tests/test_hooks_startup_perf.py`、`tests/test_pending_asar.py` |
| `_lookup_node` 等价性 | 对嵌套路径、目录路径、缺失路径、`.map` 节点与 `dict(iter_files(header))` 行为一致 | `tests/test_hooks_startup_perf.py`、`tests/test_pending_asar.py`、`tests/test_mobile_relay_install.py` |
| 只读归档缓存 | 稳态全就绪二次 `run_hook()` 跳过 `_archive_snapshot` 与 `ensure_archive_patches`，同时照常执行 `sync_runtime`、`dedupe_legacy_mcp`、`start_auto_update`、`save_runtime_config`、`_revive_orphan_pending` 并维持 `LAST_DIAG` 一致；asar 变更 / 插件版本变更 / `injectLine` 变更 / `relayGen` 变更 / TTL 过期 / 出现 `TMP` 或 `TMP_META` / 缓存损坏均失效重扫；`optout` 不写缓存；`resolve_paths` 命中 `isZcode` 跳过 `is_zcode_asar` 且负例不缓存 | `tests/test_hooks_startup_perf.py`、`tests/test_session_start_channels.py`、`tests/test_plugin_runtime.py`、`tests/test_zero_patch_mode.py`、`tests/test_mobile_relay_install.py`、`tests/test_plugin_upgrade.py` |
| 实机只读性能核验 | 本机 370 MB `app.asar` 下，`prompt-submit` 与稳态 `session-start` 耗时显著下降，且 `hooks.json` 保持未变 | 本机隔离目录计时对比 |
