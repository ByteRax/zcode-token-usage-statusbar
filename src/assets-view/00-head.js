<!doctype html>
<!--
  会话资源中心 · 视图页（规格：specs/session-assets-ui.md）。
  本文件是生成物：由 scripts/build_assets_view.py 把 src/assets-view/ 下的分片按文件名序拼接而来，
  不要直接编辑——改分片后重新构建。

  宿主按纯文本读取本文件作为沙箱页面内容（view entry）。文件放在插件顶层、用 .js 后缀，
  是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与 hooks/*.py、commands/*.md、skills/…，
  新建子目录或 .html 会让旧版用户无法自动更新。本文件不是 JavaScript：
  不要对它做语法检查，也不要当作脚本加载。

  只读、不联网、不上传：页面只经宿主的视图工具接口取数，动态文本一律经 textContent 写入，
  不拼接 HTML，不加载任何外部资源。图标全部由脚本程序生成（文件里不出现内联 SVG 文本）。
-->
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Session Assets</title>
  <style>
