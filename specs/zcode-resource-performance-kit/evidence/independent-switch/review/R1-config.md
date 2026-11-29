# R1 配置链审查笔记（独立总开关改动）

审查对象：/tmp/rc-guard/review/independent-master.diff 对应的 src/overlay 分片（未提交）。
方法：通读 05-resmon-registry.js / 05-resmon-settings.js / 05-resmon-zz-boot.js / 00-boot-state-i18n.js 相关段，node VM 沙箱模拟启动链，overlay.js 括号深度分析确认执行顺序。全程只读。

## [MAJOR-M1] 启动恢复链把 V2 身份键剥掉：v2 开发版配置迁移「按开」永不生效
- 位置：src/overlay/00-boot-state-i18n.js:855（+ :200-202 回退）、05-resmon-zz-boot.js:311、05-resmon-registry.js:194
- 证据（执行顺序经 overlay.js 括号深度分析实锤）：
  - overlay.js:855 `state.sysmonCfg = loadSysmonCfg();` 在 00 分片顶层求值期执行（depth 3，与 state 字面量同层）；
  - `var ZU_RC_METRICS = [` 在 overlay.js:16378 才赋值 → 00:202 的 `zuRcRegReady()` 探测为 false → `loadSysmonCfg` 回退 **V1** `normalizeSysmonCfg`（00:172-198 显式字面量，不含 schemaVersion/enabled/location）；
  - zz-boot:311 `if (... state.sysmonCfg.schemaVersion !== 2) state.sysmonCfg = zuRcRegNormalize(state.sysmonCfg)` — V1 产物无 schemaVersion → 守卫放行，但此时 `c.schemaVersion === 2`（registry:194）已恒为 false → enabled=false。
  - VM 复现：`normalizeSysmonCfg(JSON.parse('{"schemaVersion":2,"location":"legacy",…}'))` → schemaVersion/enabled 均 undefined；再 `zuRcRegNormalize` → enabled=false。对照组：原始对象直达 `zuRcRegNormalize` → enabled=true（作者意图）。基线 fa65 已有该守卫与 856 行同款调用，说明新迁移表达式是在「能看到原始 schemaVersion」的错误假设下写的。
- 影响：规则 2（v2 无 enabled → 按开迁移）在真实启动路径上从不发生，v498 开发机的资源中心更新后静默变关。
- 修法：让原始 LS 配置直达 zuRcRegNormalize——zz-boot:311 改为用 `JSON.parse(ls(LS.sysmonCfg,"null"))` 重读原文再归一化（守卫相应调整），或让 00:202 在注册表未就绪时保留原始对象不先走 V1。

## [MAJOR-M2] 同根因：用户显式设置的 enabled:true 重启后回关，且会被落盘覆盖
- 位置：同 M1（00:855 + zz-boot:311 + registry:194）
- 证据（VM）：存盘 `{"schemaVersion":2,"enabled":true,…}` → 855 行 V1 归一化剥掉 enabled → zz:311 → enabled=false；随后在设置页改任意无关项（如 format）走 `zuRcSetCfg` → `persistSysmonCfg` 把 enabled:false 写回 LS，磁盘上的 true 被永久覆盖。
- 影响：违反规则 1「显式布尔照用」的恢复语义——总开关每次重启/热重载换代（新生代整脚本重求值，走同一条 855→311 链）都回到关；重启后动任何 RC 设置即永久丢失用户的「开」。另有多窗不一致：06:3361-3365 跨窗 storage 路径在注册表就绪后用 V2 归一化**原始**配置，迁移在该路径反而生效，出现 A 窗关 B 窗开的分裂状态。
- 修法：同 M1，一处修复同时解决。

## 已核对无问题
1. 新用户（无 zusage3.sysmonCfg）：`zuRcRegNormalize(null)` → c={} → enabled=false（VM 验证），无路径意外为 true。
2. LS 损坏/数组/数字：00:203 try/catch → nsc(null)；registry:129 非 plain-object 归 {} → 全默认、enabled=false，不抛异常。
3. 显式 false 再归一化不丢（VM E：false→false、true→true）；`zuRcDefaultCfg()`（registry:113 enabled:false 无 location）与 `zuRcSetCfgSafe()` 兜底（settings:126 `base.enabled = false`，V1 base 无 location）一致（问题 7 ✓）。
4. `zuRcSetCfg` 链（registry:242-278）：{enabled} 顶层键合并 → strict 归一化保显式布尔 → persistSysmonCfg 落盘 → sysmonWantRecalc → store 通知；未知键保留循环（:217）不会带回 location（:218 显式 delete，且全仓已无 location 写入方，grep 仅剩 registry:218）。
5. 设置页总开关：change 委托里 `.zu-rc-master` 类先于 data-k 拦截并 return true（settings:1071），无通用处理器再写 show.sysmon；失败时回退 `el.checked` 并提前 return，不误发后续通知（settings:1138-1145）。门面 `master(on)` 不写 state.show.sysmon、失败吞异常并返回实际状态（zz-boot:217-220）；rc 各分片已无 state.show.sysmon 写入（grep 仅注释）。
6. 热重载换代：新生代整脚本重求值重读 LS，不复用旧闭包对象（dispose 删 window.__zusageRc，zz-boot:~300）；问题只在于 M1/M2 的读取链。
7. schemaVersion 保持 2：无代码与形状变更冲突；保持 2 是已拍板迁移规则的判别依据（registry:194）；仅有的 ===2 消费点 00:694（rc block 发送门）、zz-boot:311、05-resmon-report:164（显示）均兼容——升版本反而要连改三处且无收益（问题 6 ✓）。
8. 位置删除：全仓唯一残留 `.location` 引用是 registry:218 的 delete；读侧（tooltip 定位、CfgSigOf、设置行）已随 diff 删除。
9. 并行显示：sysmonFaceHtml（v498 挂载抑制）与 syncSysmonChip 的抑制已删，39745 处 r.want 改为 `zuRcMasterOn() && curDisplay !== "none"` 独立判断；zuRcMountSync/zuRcTopMountPulse 全链删除无悬挂引用（grep）。
