# Third-party notices

本文件记录本项目参考或迁移的第三方设计与相应许可声明。本文件**不进任何分发包**（插件包与 Release ZIP 的文件集白名单不含它），随源码仓库分发。

## ck-ys/zcode-lagfix（上游参考，MIT）

本插件的「资源监控与性能优化中心」在设计与实现前，参考了 [ck-ys/zcode-lagfix](https://github.com/ck-ys/zcode-lagfix) 的以下内容（来源提交 `520b224f746583808b5f183ef4b6c990cbea024a`）：

- 只读性能观测的观测器算法与事件分类（帧间隔 / Long Task / LoAF / 滚动 / 输入 / 多会话 / 补页 / 侧栏开合 / 回前台 / 浏览器面板 / 插件任务插桩）；
- 宿主性能保护补丁的策略常量与阈值（通知合并、自适应下限、切换冷静期、隐藏窗降频、大历史拦截、面板安静期、回前台合并、补页节奏、屏外渲染减负、定时器归因）；
- 持久诊断日志的保留策略设计（预算轮转、白名单清理、活动文件保护）；
- 诊断报告的结构（环境 / 能力 / 指标质量 / 事件分类 / 修复开关状态）。

上述内容在本项目中的实现均为独立编写的代码，不是上游源码的拷贝；功能边界、配置模型、数据协议与宿主适配均按本插件规格重新设计（见 `specs/resource-performance-center.md` 与 `specs/zcode-resource-performance-kit/phase0/01-lagfix-map.md` 的迁移映射）。

上游许可文本（MIT）：

```
Copyright (c) 2026 ck-ys

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## zcode-token-usage-statusbar

Copyright (c) 2026 xhwx —— 本项目自身的 MIT 许可文本见仓库根 [LICENSE](LICENSE)，保持不变。
