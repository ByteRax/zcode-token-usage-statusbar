<!doctype html>
<!--
  社区讨论 · 视图页（规格：specs/community.md，跨进程契约：specs/community-bridge-contract.md）。
  本文件是生成物：由 scripts/build_community_view.py 把 src/community-view/ 下的分片按文件名序拼接而来，
  不要直接编辑本文件，改分片后重新构建。

  宿主按纯文本读取本文件作为沙箱页面内容（view entry）。文件放在插件顶层、用 .js 后缀，
  是因为在野旧版解包器只放行顶层 .py/.cjs/.js：本文件不是 JavaScript，不要对它做语法检查，
  也不要当作脚本加载。页面不直接联网（沙箱 CSP connect-src 'none'），只经 window.zcode.callTool
  取数；动态文本一律经 textContent 写入，不拼接 HTML，不加载任何外部资源。

  界面布局参考 antigravity-context-viewer（MIT，Copyright (c) 2026 Antigravity Context Viewer
  Contributors），仅借鉴页面区块结构与状态组织，未复制任何代码。
-->
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>社区讨论 / Community</title>
  <style>
