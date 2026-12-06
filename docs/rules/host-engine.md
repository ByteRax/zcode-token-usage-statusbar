# 宿主引擎事实与逆向排查规则

## 1. 宿主代码形态与取证
- 判断引擎是否更新过：以引擎包 `glm/.pre-acthreshold-*` 官方备份哈希对账为准，不按文件 mtime 判断（打补丁写盘会刷新 mtime）。

## 2. 宿主机制事实
- 宿主的 `getProviderWorkspaceConfigDir`（`<dataBaseDir>/.zcode/cli`）是没有消费者的死导出：勿据它改插件路径——额度链的凭据路径（`<dataBaseDir>/.zcode/v2`）与插件库存/CLI config 链（HOME 下 `.zcode/cli`）以宿主源码的实际消费方为准。
- 排查「侧栏横幅异常 / 莫名本机监听端口」先对账营销横幅链（轮询→可信源 URL+SHA256 登记→安全下载解包→loopback server→sandbox iframe），不是异常进程；未来要在侧栏挂远程内容可复用该可信源模式。
- 迁移判定勿用「旧串不残留」去判「旧串是新串前缀」的段（恒假）——改用前缀标记计数。
- 要在网络层给宿主挂钩子：fetch 与 node:http(s) 两处都包、请求体按 Buffer 处理；写钩子/测试前先从引擎包读真实调用形态（`LC_ALL=C grep -ao "函数名.\{0,N\}"`），夹具照抄这个写法，并加一条真实 Node 运行时向本地服务器发请求的用例。
- 「上下文变化：…→… · 减少…」一行是服务端拼进提示的（引擎包、`app.asar` 与本仓任何产物里均零命中），客户端与插件都去不掉、与插件 tooltip 的「压缩消耗」无关；搜证时 `~/.zcode/cli/artifacts/` 下的历史工具结果会命中，不是生产方。
- 旧 SessionStart 提示以 `hook_context` 条目写进会话历史且恢复会话时保留：删掉的旧提示在恢复的老会话仍会出现，升级插件无效，只能新开会话消除——先做版本考古（§4），别判回归。
- 恢复会话报 `project.session-lineage-invalid`：先查 `~/.zcode/worktrees/<4 位十六进制>/` 下已注销、只剩空壳（无 `.git`）的目录——引擎对「目录不存在」走宽限分支、对「存在但无 `.git`」判 other 拒绝。删空壳即可恢复；要重建用 `git worktree add --detach`，别只 `mkdir`。

## 3. 口径对照（用户报「插件与宿主显示不一致」先对表再查链）
- 宿主自身 tok/s 是单请求完成态读数 `output×1000÷(duration−first_content)`，无估算态、无轮内聚合；与本插件会话加权均口径不同，不是 bug。
- 宿主恢复的历史轮 `outputTokens=0` 但 startedAt/endedAt 齐全；老会话里可见的历史统计行是模型时代贴在正文里的文本，不是宿主数据。
- 子代理轮头从不带 `outputTokens`（tracker 读数是 null 不是 0），勿据轮头判子代理「零输出」。

## 4. 版本元数据与 issue 排查
- 用户 issue 不可复现时先做版本考古：从截图读版本号与文案/控件特征定位其运行版本，对照该版本行为，不用当前版本脑补；DevTools 里 `radio.click` 是恢复主题最稳的方式。
