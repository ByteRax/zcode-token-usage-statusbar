<!--
  扩展视图页面（市场行情中心 · V4 原生金融工作区）。宿主按纯文本读取本文件作为沙箱页面内容（view entry）。
  文件放在插件顶层、用 .js 后缀，是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与
  hooks/*.py、commands/*.md、skills/…，新建子目录或 .html 会让旧版用户无法自动更新。
  本文件不是 JavaScript：不要对它做语法检查，也不要当作脚本加载。

  V4 契约：specs/market-v4-bridge-contract.md（唯一接口依据）。数据一律来自挂载的
  market_snapshot / market_action；页面不内置任何行情数据（零 mock），空态/错误态/降级态如实呈现。
  与 V3 的差异：五一级页（市场/自选/日历/资讯/预警）+ 次级（设置/诊断）；请求按
  queryKey+seq+configRevision+generation 归约（R05）；内存 LRU ≤128KB、禁止 storage 持久化（R04）；
  行按 instrumentId 复用节点（keyed patch，R10）；可见性自判并上报 view.visibility（契约 §6）。
  动态数据一律 createElement/createElementNS + textContent，不用 innerHTML（快讯/日历是不可信文本）；
  图标用 createElementNS 建 SVG；画布取色走 getComputedStyle 读语义变量（UI 棘轮零新增指纹）。
-->
<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Market</title>
