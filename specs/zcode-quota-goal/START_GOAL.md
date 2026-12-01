# 直接发送给 ZCode 的启动指令

```text
/goal
在当前 zcode-token-usage-statusbar 仓库完整实施「工具调用与 ZCode MCP 套餐额度消耗明细」。实施包路径：<替换为解压后的绝对路径>。
开源 ZCode 源码目录：AUTO（可改为绝对路径）；当前运行 ZCode app.asar：AUTO；本机数据目录：AUTO。
先完整读取实施包 README.md、GOAL.md、specs/01–05、contracts/contract.md、reference/PUBLIC_EVIDENCE.md，打开 demo/index.html 作为视觉和交互参考。严格以当前工作树的 AGENTS.md / .zcode/rules/ 和当前宿主运行契约为准；按 GOAL.md 使用最多 10 个有独立任务的 Subagent，先并行三方取证，然后按阶段门实际编码、测试、Review、修复、构建同步、安全本地部署与真实 Electron 验收。持续循环至所有适用验收项通过或有证据的阻塞；不要停在分析报告，不要把设计样例或公开源码猜测直接当生产接口。缺少局部证据时先实现已核实的部分和显式降级，绝不编造额度或会话归属。保持当前用户改动，默认不重启客户端、不付费探测、不修改实际 app.asar 或宿主 DB/凭据、不远端推送、不发布。最终输出变更、证据、测试、截图和残余风险。
```

如果宿主没有 `/goal` 斜杠命令，请通过界面的 Goal 模式选项启动，将其余正文发送给 Agent。不要将 `AUTO` 当作环境变量或未经支持的 CLI 选项。若只能单代理执行，依照 GOAL.md 同样的职责与检查点串行执行，明确实际情况。
