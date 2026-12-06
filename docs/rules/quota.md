# 套餐额度链规则
支持范围冲突时以 [docs/quota-support-audit.md](../quota-support-audit.md) 为准，不以本文件或口头记忆为准。

## 1. 适配器
- env 直连无源可映射是刻意 fail-closed（API key 无法证明归属厂商）；排查「官方域却暂不支持」先问接入方式。
- 不做用户自定义模板/JS 解析器（攻击面+白名单冲突），新协议只加适配器。
- unverified 适配器未经真实账号实测，任何文档不得写成已验证。
- 重置卡轮询器独立链，不接熔断器。
- 拉取模型列表时，端点出现宿主规范表没有的新模型就同步补 `OFFICIAL_GLM_MODEL_IDS`（宿主只对官方名单与单向迁移入口归一、不比较 Registry）。

## 2. 凭据与安全
- 改解密语义两条消费方（额度/model-puller）一起看；热换竞窗旧闭包可能透传密文，`enc:` 前缀闸是最后防线。
- keychain 密钥、解密出的凭据与换发 token 只在内存，不落盘、不进日志与诊断；宿主凭据库只读不写。
- 发 key 域白名单=各适配器官方域 + 用户自定义中转的本域，绝不发第三方；凭据发现优先级 env → `quota-secrets.json`（运行目录 0600）→ 自动发现（宿主 provider_config.json；Anthropic 另读 `~/.claude/.credentials.json`）。

## 3. 状态机与显示门控
- 别在主进程按凭据合并（响应无账号标识），别放宽成有交集即合并——不同账号可有同刻发放的活动卡。
- SSH 远端分栏直接显示本地额度（宿主 provisioning 同账号事实）。
- 限额恢复自动续跑默认关（渲染端 `zusage3.autoResume`，⚙「ZCode 增强」分区首位）：到点强刷、确认额度恢复后才发「继续」；也认得被 1308 中断的其他会话，切过去发、发完切回（真机 E2E 实证）。

## 4. SCNet 账本估算（无凭据）
- SCNET_CREDIT_RATES 转写自 dsh，发版前须按官方 Credits 抵扣表人工核对。

## 5. 边界
- 额度与本地 token 统计两条链互不推导：不要为一方从另一方推数。
- 面板成功但 chip 不见：先分清源状态走 `quotaSources` 通道、chip 走快照通道。
- 热换生效证据=sync 链 marker 被自动销账或额度链行为恢复；overlay 热重载验证不覆盖主进程模块。
