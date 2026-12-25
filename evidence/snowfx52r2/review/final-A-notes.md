# A 路审查证据（绑定 be4dd317，基线 60ba7183）

私有克隆：<私有克隆>/r（报告完成后即删，本文件是留存证据）。

## 定向测试（未变异基线）
node --test：render-report / replay / finalize / auto-mode / gpu-visible / hot-reload / perf-contract / 52-gpu-mode / gpu-consumption / gpu-layout / lifecycle / mpm-conservation → 106 pass / 0 fail。

## MAJOR 候选：finalizer 跨 patch 状态泄漏（定级 MINOR/MAJOR 边界，最终定 MINOR）
- 依据：src/theme-pack/snowtale/18-mpm-patches.js 的 drain()（L434–514）与 discard()（L520）都不调用 finalizer.release()/reset；
  23-patch-finalize.js L51 begin 对 st==="waiting" 幂等返回（不重置 waited/waitedMs）。
- 序列：patch A（gpu-primary，检查点落后）→ plow 驶出 → beginFinalize（waiting）→ step 1–2 次 → forceDrain()/setGpu()/discard() 同步收尾
  → finalizer 停在 waiting（waited≥1、beginMs 为旧墙钟）→ patch B（gpu-primary）收尾 → begin no-op → tick 延续旧计数：
  B 的等待窗口被缩短（最多 2 步）；若 A 强排到 B 激活间隔 >80ms，B 第一次 tick 即 waitedMs≥80 立即 timeout。
- 复现（克隆内已跑）：A 等待中 forceDrain 后，B 的收尾在 1 个物理步后 timeout（正常应 3 步），stats.finalizeTimeouts=1 被误计。
- 影响：B 的「有界异步收尾」退化为立即按最新检查点＋重放同步收尾——质量账本仍闭合（gap 如实记账），雪浪尾部回铺滞后变大；诊断计数失真。只影响紧随的第一个 patch。

## 变异验证（先跑未变异基线确认绿，再逐个改坏）
1. 48-render-report.js raxSnowRenderReportVerdict 改为永真 → theme-snowfx-52r2-render-report 4 例红
   （「每一份 GPU 结果过十项检查」「Verdict 的每种拒绝条件」「同一代际多帧」「noteRendered 旧结果拒收」）；52-gpu-consumption 同名十项检查用例红。→ 测试有效。
2. 42-scene.js mpmSubmit 空 report 时不再清 mpmPending（保留旧 pending）→ gpu-visible（含 314「未送达的回报必须作废」）、
   render-report、vis-backend 全部存活。原因：314 用例的帧B 走 26 分片的二维路径（syncMpm L881 直接清，不经过 mpmSubmit），
   一维回退路径（无 26 分片、走 mpmSubmit L144）的「画了→回调未到→下一帧没画→迟到回调不补发」序列无用例。→ 测试盲区（实现本身正确）。
3. 24-mpm-auto-mode.js decide 的冷却检查（L180）旁路 → auto-mode 19 例全存活、52-gpu-mode 9 例全存活。
   原因：L113「冷却期内慢 CPU 也不再交棒」循环内 patch 数少，实际被最小驻留（dwellOpen 的 4-patch 窗）遮蔽；冷却没有独立于驻留的用例。→ 测试盲区。
4. 10-snow-physics.js shiftMass 去掉接收列容量钳（room）→ 52-mpm-conservation 5 例、52r2-avalanche 14 例全存活。
   原因：守恒断言对「接收列超出 cap」不敏感，无用例断言 heights[j] ≤ capProfile[j]。→ 测试盲区（实现本身正确）。

## 已核对、未发现缺陷的方面
- P1-01 空几何六局面：①补丁在没画出几何：42 syncMpm L863–881（二维）/L906–921（一维 drawn=false→repW=null→mpmSubmit 清 pending）、
  11-render L224/L251–253（画出才 Begin/回报）均不回报；②迟到回调：42 onFxLayerRendered pending 已清→return，同帧重挂先置 null 不双发；
  ③主题切换：42 dispose L1517–1518 清 pending/onRender + 18 noteRendered 的 view!==patch.viewObj 拒收 + verdict 代际检查；
  ④新旧补丁复用视图：viewObj 属 patch，noteRendered 校验 view 身份；⑤裁剪完全在外：48 Finish outside-clip 拒收；
  ⑥Canvas2D 回退：11-render 画出才 mpmSend，空 report 直接 return。39 L561 逐点清 contrib。
- P1-02 收尾：drain 流水线（capture/select/replay/validate/classify/transfer/release）账本闭合；toBlade 可负补差额；drain 后再 drain 幂等 already:true；
  forceDrain/discard/setGpu/设备丢失同步收尾（setGpu L559 对 finalizing 立即 drain）；DRAINING 期间 step 不提交 GPU 步不推进 stepSeq（step L301 直接 stepFinalizing）；
  view.finalizing/toBlade=0 防重复入账。唯一缺陷即上述 finalizer 泄漏。
- P1-03 重放：22 缺步即断、missing/truncated 如实、不伪造输入；18 drain 的 gap=fplan.gapSteps+(replaySteps−replayed) 闭合；激活时 history.reset() 不串 patch。
- P1-04 AUTO：decide 只在激活调一次；probe 有 sinceProbe≥4 界；switchTo 清各 streak；notePatchEnd 幂等（rec.on）；非法模式 setGpuMode 拒收保原值；
  补丁中途 set 模式只在下 patch 生效；upload 失败降级后结论口径一致（rbN=0→soft-bad 回退）。
- 适配层：shiftMass 守恒（Σh·ρ·w 等量平移）且 move≤room 钳接收列容量、heights 不为负；skimMass 每列每轮 ≤60% 高、三轮后 ≥0.4³ 初始高、取走 ≤ 请求；
  takeMass≤0.9 列存量；place 拒收撤回 capLoss/spawned、调用方（spill L5746→retire；depositBelow L6095→雪檐模块报 lost）不双计；giveMass 拒收入 capLoss（settleCornice L6139）不重复记。
- importState：不覆盖 pMass（刻意，F32 对账 1e−6 相对容差）、材料号导入并刷新 Lame/CFL、坏值整份拒绝；exportState 为精确逆。
- 13-engine-bridge：__raxSnowGpuMode/__raxSnowPlow 经 expose→Object.defineProperty(win,…)（隔离世界 window）、在 mount 内挂、dispose 按身份删；
  不读写设置键、无持久化；__raxSnowGpuMode 未挂载/无 simulation 时 getter 返回 null；__raxSnowPlow 仅 set（读为 undefined）。

## 未查（角色外/时间外）
19-gpu-mpm 全文（WebGPU 缓冲/管线细节只抽查回读完成与 noteRendered 段）、25/26/27/28/29/30/31/46/47 视觉模块内部、
10-snow-physics extract/deposit/relax 全链、41/42 的非 MPM 部分、证据 jpg/mp4 内容、evidence/perf README 数字、47 个既有测试改动的逐文件口径核对。
