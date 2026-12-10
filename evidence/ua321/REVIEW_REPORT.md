# 独立对抗审查与复审（全部全新实例、只读）

## R1（三路并发，对象=实现批 654e357a/4b710b61）
- R1A 归属正确性：**BLOCKER** F04 FORCE 时钟被快路径刷新（承诺落空，帽外盲区不可达）→ 修复=FORCE 时钟独立（at 仅重算路径刷新，新增 POLL_AT 承担 3s 对拍）+ 帽外改写反例测试；MINOR×2（对称互换措辞错位、F01 表述矛盾）→ 注释/测试/矩阵改写。
- R1B 口径统一：**BLOCKER** cost 游标漏 ua_digest（ua 下翻页必 stale）→ 签发补齐（三签发一校验对称）；**MAJOR** 快照 coverage 分母未同步 → 分母=确认+本轮冲突候选、无候选省键（详情/快照逐例相等由反例验证）；MINOR×4（超帽/noTurn 信号、docstring、会话 digest 帽边界、导出 reason 折叠）→ 修复/在案。
- R1C 健壮性与测试：**BLOCKER** turn/session 卡 IIFE 旧 statChartStamp 写点覆写 UA 指纹（主路径死代码）→ 统一 statChartStampUA；**MAJOR** F04 swap 测试前提为假（注入制造过关）→ 重写为帽内立即重算 + 新增帽外 FORCE 反例；MINOR×3（uaScope 零测试→补导出例、stampUA 版本门、avg_tps 门）→ 修复。

## R2（两路并发，对象=R1 修复批 4ea7f12a）
- R2A 后端：0 BLOCKER/0 MAJOR。FORCE 双时钟模型、cost 游标对称性、快照/详情 coverage 逐例等价、noTurn 信号顺序全部通过；MINOR 观察 3 条（POLL_AT 失败态残留、NULL-turn_id 宿主措辞、legacy 警示配色）在案。
- R2B overlay：0 BLOCKER/0 MAJOR。写点四处全 UA、版本门自洽、reason 四值映射一一对应、G15 杀伤力属实；MINOR 5 条（畸形帧 main-指纹 fail-soft、未知信号前瞻脆弱、测试死代码、两门缺行为例、注释夸大）→ 死代码/注释已清，其余在案。

## 收敛判定
R1 的 3 BLOCKER + 2 MAJOR 全部修复并经 R2 独立复核通过；R2 仅余 MINOR（已清卫生项+在案观察）。**BLOCKER/MAJOR 清零。**

## 终版门禁
GATE PASS run-id=20261210T212750-26db50e5（node 7915 失败 0 + python 3869 失败 0；sha 见 gate-report.json；其后仅 evidence 文档提交）。R5/R6 复核口径：本批无新增 BLOCKER/MAJOR。
