# UA 3.2.1 实施报告（基线 143f603d；PR #870 之后）

## 结论速览
F01–F13 全部有处置结论：FIXED=F02/F03/F04/F05/F06/F07/F10/F12/F13；CONFIRMED-FIX-BLOCKED=F01（宿主持久化缺口，接入条件在案）；边界披露=F08（subagent 嵌套宿主禁用/workflow 深树）、F09（turns 结构性 legacy、sessions/projects 独立语义保留）、F11（物化量级可接受，去重 defer）。BLOCKER/MAJOR 清零见 REVIEW_REPORT.md。

## 关键修复
- F04 归属缓存：stamp 追加 turn_id 有界有序内容指纹 + 60s 有界强制重扫（原地改写不再无限期逃逸）。
- F02 口径统一：ua 统一范围时详情四视图派生指标行集=统一 scope 行（纯子模型有速度、rateCoverage 同分母、与卡同源）；legacy 不变。
- F03 趋势指纹：turn/session 指纹并入 agentUsage.combined 修订；悬停中变化记 suppressedRefresh，离悬恢复。
- F05 游标：确认子集合摘要（uaDigest）入指纹 → 集合增减 cursor_stale。
- F06 状态信号：meta.uaScope 四态；scope 行/导出按信号分流，仅真 legacy 提示重启。
- F07 providers：每模型供应商集合并集（_mp_sets），combined 行 providers=len(∪)，与顶层同源。
- F10 性能：子代理块查询收窄到本会话子树（EQP 无全表 SCAN；真库 104.2ms→4.7ms）。
- F12 协议：版本门（v!==1→legacy）+ 标量有限非负门 + status 枚举白名单（07/10 消费端）。
- F13 coverage：分母=本轮归属域，无候选省键。
- F08/F09/F11：边界与 defer 理由如上（无确证性能问题不改造 F11）。

## 验证
- 定向：Python 8 套件（detail 24/unified 16/scope 12/issue816 44/watermark 44/dependency 14/all_projects 27/serve_stdio）全绿；Node 9 文件 243/243 全绿（含 G15 协议畸形例、F13 分母例、R10/R12 对账例）。
- 真实渲染：evidence/ua321/screenshots/（四卡+弹层+全景深浅；双标题去重后）。
- 终版门禁：run-id 见 gate-report.json。

## NOT_RUN / 边界（如实）
- 真机 detail 中心 F06 文案截图（复刻页无 usage-detail 桥，由 dialog 组件级测试覆盖）；Windows/Linux/arm64；宿主「同 toolCallId 非空 turn_id 改写」是否实际发生无法从存量反证（已按防御实现）；F01 恢复场景真机端到端（依赖宿主接入条件）。
