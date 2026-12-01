# 原型与辅助探针校验记录

- JS (`node --check`)、Python compile、JSON parse：通过。
- 在合成 app.asar 与 SQLite 上运行探针：索引、关键词偏移、schema 输出正确；文件 SHA256 不变；数据库缺失返回非零且不新建。仅合成 fixture，真实 ZCode 格式及权限待 G0–G2 验证。
- Chromium Playwright `set_content` 测试：两套四 Tab、搜索、记录详情、Escape、设置开关、浅色和 375px MCP 各 Tab 无横向溢出、接口不可用场景通过，无 JS pageerror。容器限制 file:// 导航，改为对同一份独立 HTML 内联加载；不代表真实 Electron/宿主 UI。
- previews/ 中 11 张 PNG 均为离线 HTML 原型截图，不是实际 ZCode 界面，不是接口响应证据。
- 未验证：实际运行 app.asar、本地数据库、真实账号请求、宿主字体、真实会话导航、真实插件构建/同步/热部署；由 Goal 在用户本机完成。
- 演示不含真实数据接线；自定义日期、精确会话下钻、真实导出及真实额度刷新须按规格实现。
