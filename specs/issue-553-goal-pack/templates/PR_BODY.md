## Summary

Refs #553

- [填写实际实现内容；不自动关闭 Issue]
- [填写默认 opt-in、会话范围、实际目的地、三协议及降级反馈]

## Security and compatibility

- [真实 scope/branch 校验、逐网络腿授权、context payload 白名单、错误 echo 防泄漏]
- [旧版本、引用保真、取消/回填、测试区域独立、历史元数据]

## Verification

| 检查 | 结果 | 证据 |
|---|---|---|
| 合成 fixture / 协议 mock | NOT_RUN | TBD |
| 全量 check_all / sync | NOT_RUN | TBD |
| 独立 Review | NOT_RUN | TBD |
| 隔离 Electron 真机与平台范围 | NOT_RUN | TBD |
| CI / required checks | NOT_RUN | TBD |

## Limitations / remaining blockers

[必须明确列未实测的宿主、平台、路径，及任何不能满足的质量门。仅安全和自动化通过但实机不足时使用 draft PR。]

## Rollback

[关闭上下文/撤销授权；本分支回退。已外发的数据无法追回。]

未合并 main、未关闭 Issue、未发版。不要把真实历史、请求体、密钥或敏感截图附到 PR。
