# supporters-data · 公开鸣谢名单数据分支

本分支只承载公开名单静态快照，与代码发布完全分离：更新本分支不发版、不重启、不改插件代码。

- 唯一数据文件：`supporters.json`（严格 v1 schema，见主仓 `specs/supporters.md` §3）
- 首发为**空名单**（revision 0）；真实条目必须逐人获得公开授权后经主仓 `scripts/manage_supporters.py` 生成
- 更新规则：完整快照替换（删除条目=撤回）；revision 严格 +1；updatedAt 取实际发布 UTC 时刻；回滚=发布更高 revision
- 校验：`python3 scripts/manage_supporters.py validate supporters.json --previous <上一版>`（或主仓参考工具）
- 撤回与紧急处理：见主仓 `specs/supporters.md` §5（不用 force push / 删分支冒充擦除）

本分支不触发任何 CI（主仓 workflows 无 push 触发器）。
