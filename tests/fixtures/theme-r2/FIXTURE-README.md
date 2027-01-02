# tests/fixtures/theme-r2 —— RaxBox Theme Engine 2.1 R2 对账锚（A08）

本目录是两份 parity 测试（theme-pack-scene-catalog-parity.test.cjs、theme-palettes-lights-parity.test.cjs）
与覆盖分母守卫（theme-coverage-map.test.cjs）的**仓库内独立固定期望**，替代已删除的个人
Downloads 回退（01-REVIEW「P1 可复现」；05-COVERAGE「执行」第 1 条）。

- 来源包：ThemeR2（RaxBox Theme Engine 2.1 R2 稳定性专项工作包），包根为任务包只读原件。
- 包基准日期：2027-01-01（01-REVIEW 基准 f967ccf8 → HEAD；matrix.csv／catalog.json 为上轮原件）。
- 复制执行日期：2027-01-02（run theme-r2-20270102，W1，A08）。
- 三个文件均从来源包**逐字节复制**（`cp` 后 `cmp` 校验一致），**保留全部 ID 与历史措辞**：
  matrix.csv 逐字保留 M01–M36、weather-*／buddies-*／scenes-*／palettes-*／lights-*、X01–X20、
  J01–J12 共 116 项（含 M30、M36、X19 的历史「签名」字样——按 05「旧口径纠偏」，映射为当期
  theme-trust.cjs 验收，不另设不存在的签名步骤）；catalog.json 保留 8 天气、6 伙伴、14 场景、
  10 配色、10 光效；coverage.csv 保留 116 项的建议最低证据分层（required 列）。
- **禁止从 src/ 注册表反向生成本目录期望**：fixtures 是对账的锚，方向只能是「实现 ↔ 锚」。
  发现实现与锚冲突时先人工核实哪侧是当期事实；确需更新锚时走下节流程，不许顺手改字节。

## sha256（写后即锚；theme-coverage-map.test.cjs 逐字节核对本表）

```
b4cd3ddc6e074a6f09b03b56f55b1463bc79490d322ee387e6302212cdefc699  catalog.json
90791e1fddcc3c75026e7623c900793635e72172d4f92eed76abcc49fe74993f  matrix.csv
4deaf125dc8b51b044380bc84abe18281648e12d47d07eefa0c11ca14c0cd854  coverage.csv
```

## 更新说明（换包时的唯一合法流程）

1. 从新版工作包**逐字节复制**三个文件覆盖本目录同名文件（禁止手工编辑、禁止脚本转换、禁止改行尾）。
2. 重新计算三者 sha256，更新上表（保持 `64位小写hex + 两空格 + 文件名` 格式，守卫测试按此解析）。
3. 更新本 README 的「包基准日期／复制执行日期」与来源包说明。
4. 全量跑 tests/theme-coverage-map.test.cjs、tests/theme-parity-fixtures.test.cjs 与两份 parity：
   分母守卫核对 116 ID 集合、required 层合法性与 catalog↔matrix 互锁；parity 核对实现 ↔ 新锚。
   若 ID 集合变化（分母漂移），必须先在专项台账登记分母变更，再动 fixtures。
5. 环境变量 RAXBOX_CATALOG／RAXBOX_MATRIX 仍可显式覆盖材料路径用于还原旧对账，但覆盖路径
   坏、缺件、空、重复、损坏一律**失败**（绝不回退、绝不 skip），见 tests/helpers/parity-fixture-load.cjs。
