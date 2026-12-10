# specs/pc4-weather.md — 天气服务与环境引擎（PC4 Beta）

状态：已实现（12-env-service 重写 + 05-pet-env-core 纯逻辑 + 05-pet-env-fx Canvas 层）。取代 specs/smart-pet-env-chat.md 天气篇；IP 定位全链已删除（X02）。

## 1. 单一城市服务与授权

- 仅手动城市：输入→搜索（open-meteo geocoding）→同名候选（国家/行政区展示、placeId 精确选择，不按城市名偷换）→选择后才可刷新/自动；清空城市真实写 null 并停自动；撤权（consent:false）清快照/缓存/候选、停自动，城市保留但零联网。
- `consent!==true` 全程零网络（含预览/聊天/启动/配置回填）。默认 consent=false、refreshMode=manual、effectScope=off、chatContextConsent=false。
- 端点白名单硬门：仅 `geocoding-api.open-meteo.com/v1/search` 与 `api.open-meteo.com/v1/forecast`；HTTPS GET 固定路径+参数白名单；拒绝其他端点/私有目标/非预期 redirect；超时 ≤10s；响应 ≤256KiB；候选 ≤10。
- 单飞与代际：placeEpoch 随 select/清空/撤权 bump；先清旧快照、abort 在途，旧回包即使成功也丢弃（不采用 newest-any-city）；缓存键 placeId|epoch；天气 1h（now<expiresAt 才新鲜）、地名 ≤7d LRU；失败退避 60s/5m/15m/30m→cap 1h（cancelled/not_found 不进）；手动刷新同走缓存/退避；自动刷新唯一 deadline 定时器（城市+consent+auto+可见才武装；恢复至多一次合格刷新，无补发风暴）。
- 冷恢复：主进程重启后 weather-get 带 rendererView 城市（无坐标）→ 注册表未命中时按 placeId 重新 search 精确认领（认领不到 `place_gone`）；认领成功把坐标补落盘（store 特权写 `pc4SetWeatherCity`，恰 6 键 placeId/city/admin1/countryCode/latitude/longitude；渲染端 patch 白名单不含 city，view 永无坐标）。
- 归属：天气页常驻「Weather data by Open-Meteo.com」链接（PC4_WEATHER_ATTRIBUTION）。**许可复核结论（2026-12-06，open-meteo.com/en/terms 实查）**：免费层限非商业用途、CC BY 4.0 署名（本插件 UI 已常驻归属链接，达标）；限额 600 次/分/10,000 次/日（本插件单飞+1h 缓存，日调用量个位数，无风险）；本插件无订阅/广告，属非商业范畴 ✓。

## 2. 七类效果与 WMO 映射（registry 逐字）

thunder 95/96/99（雨线+小区域静态闪电图标，不闪全屏）→ snow 71/73/75/77/85/86 → rain 51/53/55/56/57/61/63/65/66/67/80/81/82 → frost 仅 48（霜雾≠低温）→ fog 仅 45 → heat（温度或体感为有效有限数且 ≥35°C）→ wind（windKph 有效有限数且 ≥40）。其余代码 0/1/2/3 仅基础昼夜氛围；缺值/null 不转 0、不推断；非预警工具、不生成灾害事实。

## 3. 环境渲染器预算（05-pet-env-fx）

同窗口至多 1 层（模块槽位，第二实例 layer-busy）；帧率空闲 ≤30fps / 工作 ≤15fps；粒子 local ≤24 / window ≤64、工作档 ≤1/3（thunder 减半、frost ≤16、fog 零粒子）；DPR ≤2、backing ≤2M；reduced-motion 恒静态；hidden/失焦停拍（rAF 停车，update/resize 拉起）；连续 >50ms×3 长帧降静态、稳定 30s 迟滞恢复；每帧不读布局（几何缓存+单 ResizeObserver）；pointer-events:none、aria-hidden、不改窗口 z-order/bounds/焦点；dispose 全清 rAF/observer/canvas/槽位。本层画七类天气与 dayNight 驱动的昼夜四相天空（v744 与 main D 候选 86cdd416 合流：dawn/day/dusk/night 本地墙钟四相，装饰不冒充天文）；前景十一款像素道具链在 05-pixel-mascot（独立 DOM，开关唯一权威＝environment.dayNight 双驱动本层与道具链）。env-sun/env-moon 场景色仅存留注册。场景色值只登记 00-ui-a ZU_TOKENS.color（host:null 场景装饰色），分片零散落色。

## 4. 验证

tests/pet-companion-env-service.test.cjs（20 例：白名单/授权门/单飞/epoch/退避/缓存/认领/映射边界）、tests/overlay-pet-env-fx.test.cjs（11 例：单层/帧率/粒子/静态/停拍/dispose）、tests/overlay-pet-env-core.test.cjs（16 例）、pet3-loop PC4 天气回路（选择落盘→重启认领全链）。UI 八态（空/加载/取消/成功/失败/过期/撤销/失效）由 tests/overlay-pet-env-ui.test.cjs 锁定。
