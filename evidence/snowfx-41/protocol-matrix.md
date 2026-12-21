# SnowFX 4.1 · protocol-matrix（兼容矩阵）

门：Core 只在包 `ready {version}` ≥ 1.3.0（`zuThemeVerGe`，`05-theme-session.js`）时给 `env` 附 `ai`、投递 `event`；`mount` 载荷恒为旧契约三键。

| 组合 | env | event | settings | 行为 | 证据 |
|---|---|---|---|---|---|
| 旧 Core ＋ 新包（1.3.0） | 三键，无 `ai` | 无 | 31 键（旧 Core 不知道新键） | 包侧 `env.ai=null` → 中性；**但 31 键设置过不了新包的 33 键精确校验** → 包 `fault init_failed`，Core 显示默认主题（不半激活）。实际不会发生：新包依赖 `snowtale.schema@1.1.0`，旧 Core 的静态目录/清单校验先判 `unsupported`／依赖不闭合 | `tests/theme-snowfx-41-protocol.test.cjs`（中性）、`theme-snowfx-41-schema-migration.test.cjs` |
| 新 Core ＋ 旧包（≤1.2.x） | 三键（不发 ai） | 不投 | 31 键（新 Core 对旧锁用旧 schema，不迁移旧代） | 旧契约原样，旧包不感知 | protocol「ready 版本 <1.3.0 永远不收 ai 与 event」 |
| 新 Core ＋ 新包 | 带 `ai` | 投 | 33 键（31 键旧存盘读路径内存补齐并原子写回） | 完整 | protocol 9 用例、迁移 8 用例 |
| 旧 Core ＋ 旧包 | 三键 | 无 | 31 键 | 不变 | 既有 `theme-*`／`overlay-theme-*` 全家族 |

畸形与生命周期：`phase` 非法→unknown；`speedTps` NaN／负／字符串→null（中性），>2000→钳 2000；`seq` 重复／乱序／旧代际→丢弃并计数；`dispose` 后拒收；速度 ≤4Hz、3s TTL；success 30s／error 10s 冷却；inputPulse 5Hz（Core 产源未接，见 final-report 遗留）。
