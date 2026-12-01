# 未适配宿主的兼容性提示与强制更新判据

## 范围与规则

- `HOST_TARGETS` 只钉人工核验过指纹的客户端版本；表外版本由安装链 `derive_target` 严格推导适配，4.x 起按设计不再新增登记（[ZCode 4.1.2 自动压缩引擎兼容](zcode-4.1.2-compatibility.md)）。**「未登记」不等于「未适配」**：会话启动的兼容性提示与强制更新只建立在「已装插件确实带不动当前宿主」之上。
- 判据统一为 `overlay_install._host_adapted(pi, version)`：表内版本视为已适配；表外版本取 `renderer_bridge.bridge_applicable(asar)` 的只读预判。预判与安装链打桥是同一套判定（`_inspect_deploy`，`fingerprint=False`），不算整包摘要、不写盘、不取锁，返回 `True`（可推导或已带桥）/ `False`（推导被拒）/ `None`（读档失败或非宿主包，无法判定）。
- SessionStart hook（`overlay_install.run_hook`）：
  - 未注入分支的强制更新 `force` 与三条故障提示的兼容性尾注（`_compat_notice_line`）只在「未登记 ∧ 未注入 ∧ 预判不为 `True`」时成立。预判为 `None` 按未适配处理——宁可多提示一次，不撤 issue #247 的 fail-safe；文案则按下文「提示文案」分两态。
  - 已注入与刚装好的分支不变：以实际桥状态为准，`skipped-unknown` 才 `_notify_compat_once`（按 宿主版本 × 已装版本 去重）。
  - 表外可推导的宿主（4.x）：客户端升级整包替换 `app.asar`、注入行被冲掉后，只给「状态条补丁已排定：完全退出 ZCode 后会自动完成替换」，不带「未登记适配…升级到新版后状态条才会恢复」，自动更新也不绕过 1 小时限频。
  - 宿主版本或注入态读不出（`hostBuild=None`、`st=None`）时不进入这套判定：不预判、不提示、不强制更新——探测失败既不等于未适配，也不等于未注入。已注入时同样不预判（4.x 恒为未登记，不能每次会话白探一次）。
- 提示文案按预判结论分两态。推导被拒（`False`）沿用 issue #247 的「未登记适配 ZCode x.y.z：…升级到新版并重启 ZCode 后状态条才会恢复」，此时这句话成立。无法判定（`None`：读档失败、非宿主包或状态不明）只陈述事实——「暂时无法确认能否适配 ZCode x.y.z（渲染桥预判没能给出结论），下次会话会重新确认」，并如实说明已触发自动更新还是已被显式关闭，不下「升级新版才恢复」的结论：读档失败把用户引去等新版，正是 issue #592 的那种误导。
- `/zusage-doctor` 的「客户端版本适配」行同判据（[体检规格](zusage-doctor.md)）：已登记，或表外且预判为 `True`（含可打但尚未打上）→ `OK`，后者文案为「当前插件按结构推导适配这个客户端版本（未登记指纹表）」；预判为 `False` → `WARN`「当前插件 v… 还没有登记 ZCode x.y.z，结构推导也被拒」，动作指向检查插件更新；预判为 `None` → `WARN`「无法判定当前插件能否适配 ZCode x.y.z（渲染桥预判没能给出结论）」，动作指向稍后重跑体检。桥是否真的在位由「逐问速率行补丁」行单独报告。

## 验收

| 场景 | 预期 | 验证 |
| --- | --- | --- |
| 表外可推导宿主 + 未注入 + 安装已排定（客户端更新后的常态） | 「已排定」提示不带「未登记适配」；自动更新 `force=False` | `tests/test_session_start_channels.py`、`tests/test_plugin_upgrade.py` |
| 表外宿主 + 推导被拒 | 三条故障提示带兼容性尾注「未登记适配 ZCode x.y.z…状态条才会恢复」；`force=True`（issue #247 契约不变） | 同上 |
| 预判自身失败（读档异常、非宿主包） | 按未适配处理：`force=True` 保留；尾注只写「暂时无法确认能否适配 ZCode x.y.z」，不写「未登记适配」或「状态条才会恢复」 | 同上 |
| 宿主版本读不出、注入态不明、或注入在位 | 不预判、不强制更新、不带尾注 | 同上 |
| `bridge_applicable` | 可推导、已带桥、表内指纹一致均为 `True`；推导被拒（含表内版本资产漂移且推不出）`False`；文件缺失、读档失败、非宿主包、未知的 result 状态或缺 `status` 键的载荷均为 `None`；每条返回路径都不调 `source_fingerprint`，不改归档字节与 mtime、不落文件 | `tests/test_renderer_bridge.py` |
| 体检 | 桥可推导但尚未打上 → 「客户端版本适配」`OK`、「逐问速率行补丁」`WARN`；推导被拒 → `WARN`「还没有登记…结构推导也被拒」；无法判定 → `WARN`「无法判定…预判没能给出结论」，不带「等适配版」 | `tests/test_zusage_doctor.py` |
| 实机 | ZCode 4.1.2 升级后首次 SessionStart 只出现「已排定」提示；安装完成后 `plugin-session-start.json` 的 `host.bridge` 为 `present` | 桌面验收 |
