# 规格：托管 Python 运行时与统一解析（managed-python-runtime）

状态：草案（WP01 起立，随 WP02–WP05 实现修订）。
所有者：解析器 `python-runtime.cjs`（Node 侧，inject-main 热换模块清单成员）；配置迁移 `overlay_install.py`（save_runtime_config）+ `runtime_lock.py`（语义不变）；诊断 `overlay_install.py native_chain` / doctor。
适用范围：ZCode 桌面（主桥、移动中继、原生扩展、更新器）；**不适用**：WorkBuddy（自己的解释器链）、远端 SSH/WSL/Docker（执行端独立解析）、MCP（保持 `.mcp.json` 直启 `zcode-python`，不动）、hooks 静态链（保持 `zcode-python → python3 → python → py -3`，不动）。

## 1. 目标与非目标

目标：
1. 修复「安装期写入的 `python_path` 过期后永不自愈」：托管资源 r1→r2 切换/清理后，主桥、更新器不再永久 ENOENT（复现见 `dist/managed-python-goal/evidence/WP01/repro-stale-path.py`）。
2. Node 侧统一解析器：所有 Python spawn 点经同一候选链与探测，单飞、有界缓存、失效可恢复。
3. 诊断可区分「静态文件齐」「解释器可执行」「MCP 真连接」三级，不再以静态就绪冒充动态健康。

非目标：不改 hooks.json 静态链与退出码契约；不改 `.mcp.json`；不引入 Node 中转；不做新设置 UI；不改统计口径；不新增必带第三方依赖；Python 3.8+ 兼容保持。

## 2. 配置模型（最小扩展，兼容旧加载器）

- `python_path`（既有键，语义不变）：解析的**首选输入**。旧版加载器只认它，继续是兼容投影。
- `python_path_source`（新键，可缺省）：
  - `"auto"`：安装/SessionStart 自动写入（含本次起所有自动写入）。
  - 缺省：存量值一律按 **unknown/legacy** 处理——视为可能是手写 custom，**绝不自动覆盖**。
- 运行时模式不做 `mode` 开关（01-C2：无新 UI 需求，保持内部 auto + 显式路径语义）。用户想固定系统解释器 = 手工把 `python_path` 写成目标路径（unknown 来源，解析器优先且不迁移）。

## 3. 迁移与自愈规则（WP02）

`save_runtime_config`（overlay_install.py）从「defaults 只填缺失」升级为：
1. 记录值为空/缺失 → 写当前 `sys.executable`（现状不变）+ `python_path_source:"auto"`。
2. 记录值带 `python_path_source:"auto"` 且当前解释器可验证为托管入口/合法解释器 → 更新为当前值（幂等，两次结果一致）。
3. 记录值 unknown（无标记）且仍存在、可执行 → 不动。
4. 记录值 unknown 且已消失：仅当「当前执行解释器可验证为托管入口，且记录路径与当前解释器同属一个可核验的托管资源根（以当前入口的真实路径为参照，不猜测 HOME、不遍历磁盘）」→ 判定为历史自动写入的过期托管记录，更新并补 `"auto"` 标记；否则保留原值，只产出 `PYTHON_PATH_STALE` 诊断（WP05 消费），Node 侧按 §4 只读回退。
5. 任何情况不写回「不可执行/不存在」的目标路径；更新经 `update_config` 既有锁事务；损坏 JSON/锁忙沿用现有 fail-open。
6. `update_config` 的 defaults/changes/merge 语义**不改**（runtime_lock.py 不动）。

## 4. Node 侧统一解析器（WP03，python-runtime.cjs）

- `resolveRuntime(ctx, policy)` → `{executable, prefixArgs, source, epoch, reason}`：
  - 候选序：CFG `python_path`（custom/unknown 一律先试、**仅该路径**，失败不静默换源用于「用户显式意图」场景——查询链允许只读临时回退但结果标 `source:"fallback"`）→ 已验证托管入口（见 §5）→ 平台默认（win `python`→`python3`→`py -3`；其它 `python3`→`python`→`py -3`）。
  - Windows `py -3` 表示 `executable:"py", prefixArgs:["-3"]`；一律 argv 数组 + `windowsHide:true`，无 shell 拼接。
- `probeRuntime(candidate)`：`-B -X utf8 -c <固定探针代码>`（版本≥3.8、`import sqlite3,json`、内存 SQLite、UTF-8 JSON 回包）；stdout 上限、总超时、并发单飞；错误分类：`PYTHON_NOT_FOUND`(ENOENT)、`PYTHON_VERSION_LOW`、`SQLITE_UNAVAILABLE`、`PYTHON_SPAWN_FAILED`(EACCES/EINVAL/9009…)、`PYTHON_STATE_UNKNOWN`（超时/坏回包）。
- 缓存：成功按 `{candidate 身份, 配置 mtime, 入口身份}` 缓存短 TTL；失败有冷却；配置变化/入口消失/子进程启动失败触发失效；单飞防探针风暴。
- 重试边界：「解释器未启动」类失败（ENOENT/9009）可降级下一候选；业务脚本已启动后的失败/超时**不换解释器重放**（防写任务重复执行）；只读查询重试有界、同 scope、幂等。

## 5. 托管入口发现与信任（WP03，依 A1 证据落定）

- 主进程/扩展无 Agent PATH 时：优先消费 SessionStart 记录的**已验证托管入口提示**（运行目录自有元数据，含入口身份/资源版本，绝不包含会话数据）；使用前按当前安装记录核验仍有效并探针。
- `ZCODE_PREINSTALLED_TOOLS_AVAILABLE=1` 仅是环境合同存在，不作为 ready 证据。
- 不猜 HOME、不遍历磁盘、不拼 versions 目录路径、不解析/执行非官方 shim；不写宿主 installation.json。
- 关闭/删除/换资源：下一次解析重新验证，必要时安全轮换自有 Worker；不杀宿主进程。

## 6. 调用点接入（WP04）

以 `dist/managed-python-goal/CALLSITE-MATRIX.md` 为清单：N1–N12 逐点接入或标注「刻意独立/不可接入+原因」；N6 的 updateConfig 解释器改经解析器（配置事务不能因解释器失效而不可用）；mobile-relay 经注入 descriptor（N4 接缝）；extension-main 候选链换统一实现、保留归因与 15s 级超时；P4–P10 Python 侧按 §3；hooks/MCP/WorkBuddy/远端不动。

## 7. 诊断（WP05）

错误码：`PYTHON_NOT_FOUND` / `MANAGED_NOT_READY`（无可信证据不猜禁用）/ `MANAGED_UNVERIFIED`（稳定入口在位，但本进程不是它拉起——托管链未验证，不是找不到入口）/ `MANAGED_DISABLED`（仅可信证据）/ `PYTHON_PATH_STALE` / `PYTHON_VERSION_LOW` / `SQLITE_UNAVAILABLE` / `PYTHON_SPAWN_FAILED` / `MCP_INIT_FAILED` / `PYTHON_STATE_UNKNOWN`。
doctor 分级：静态清单（现状）｜当前进程探针｜隔离 profile MCP 握手（明确不启动带副作用的真实 MCP）｜UNKNOWN/NOT_RUN 如实标注；只读纪律不变；不打印 PATH 全量/环境/完整用户路径。

## 8. 验收（跨 WP 汇总，细则见各 WP 与 04-TEST）

- R07 最小复现场景转绿：r1→r2 自愈、r1 消失后主桥可恢复；unknown+dead 走诊断+只读回退不丢数据。
- custom/unknown 显式路径不被静默替换；无标记存量值两轮迁移后不变。
- 探针单飞/冷却/失效恢复负向测试全过；热换/冷文件兼容（python-runtime.cjs 属热模块清单，inject-main 接线属冷文件）。
- 分发：新文件按清单登记（根源码→插件副本→release_unpack 白名单不放宽）。

## 9. 失败状态与降级

解析全失败 → 各调用点按既有 `stats_error`/fail-open 契约呈现，不返回 0 假值；MCP 不可用按既有「旧宿主取舍」提示；Zero-Patch/远端不受本规格影响（它们不依赖主桥运行时）。
