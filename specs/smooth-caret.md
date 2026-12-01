# 平滑打字光标（Smooth Typing Caret）

## 1. 功能定位

在 ZCode 会话输入框内用自绘覆盖层光标替代原生硬跳光标，通过 FastDOM（测量与 DOM 变更分离）+ GPU `translate3d` 过渡，实现打字与移动选区时的平滑跟随动画，消除原生光标闪烁跳变与强制布局回流。

## 2. 默认状态与设置开关

- **持久化键**：`localStorage["zusage3.smoothCaret"]`，缺省为开启（`state.smoothCaret = 1`），仅当显式为 `"0"` 时关闭（`"1"` 与缺省均视为开启）。
- **设置入口**：⚙ 设置面板 → 「通用」分区 → `.zu-smooth-caret-cfg` 复选框（标题「平滑打字光标 / Smooth typing caret」），位于「上下文构成明细增强」附近。
- **即时生效**：
  - 关闭时立即卸载所有自绘光标节点（`.zu-smooth-caret`）、移除编辑器属性（`data-zusage-smooth-caret`、`data-zusage-caret-host`）并停止事件监听与定时对账，恢复原生 `caret-color`。
  - 开启时立即注入样式、挂载监听并同步当前聚焦的输入框。
- **远控页面隔离**：`mobileMode`（移动远控页面）不启动桌面光标控制器。

## 3. DOM 适配与渲染规则

- **目标编辑器**：优先匹配 ZCode 输入框 `[data-testid="v4-composer-input"]`，兼容 `[data-testid="agent-input-box"] [contenteditable="true"]`。
- **宿主容器与节点**：
  - 在编辑器父节点 `host` 上打 `data-zusage-caret-host="1"`（确保 `position: relative`），并在其末尾追加 `<div class="zu-smooth-caret" aria-hidden="true">`；
  - 在编辑器自身打 `data-zusage-smooth-caret="1"`（`caret-color: transparent !important` 隐藏原生光标）；
  - 自绘光标与注入 `<style class="zu-caret-style">` 均携带当前代际号 `data-zusage-caret-gen`，热重载换代或 `dispose()` 时只清理对应资源并彻底还原原生光标。
- **FastDOM 测量与坐标对齐**：
  - 统一先批量测量（`measureSnapshot`：`getSelection` / `Range.getClientRects` / 空编辑器缓存探针 / `scrollLeft`/`scrollTop`），再统一写入样式（`applyMutations`）；
  - 坐标按 `window.devicePixelRatio`（封顶 4）对齐设备像素（`snapDevicePx`）；
  - 非折叠选区（拖选文本）时隐藏自绘光标；滚动、首次显现或从有字变空时禁用 `transition` 直接瞬移，避免飞线。
- **打字态与闪烁控制**：
  - 打字期间（420ms）或移动光标后（220ms）设置 `data-zusage-caret-typing="1"` 暂停闪烁；
  - 空闲时按 CSS `1.05s step-end infinite` 闪烁；
  - `document.hidden` 时跳过测量与调度；`@media (prefers-reduced-motion: reduce)` 下关闭位移动画与闪烁。

## 4. 性能与安全约束

- `05-z-smooth-caret.js` 位于 `src/overlay/` 进程级分片区，顶层零副作用（仅声明函数与变量），由 `spawnInstance` 末尾幂等调用 `zuCaretBoot()` 启动。
- 采用纯事件驱动（`selectionchange`、`input`、`keyup`、`compositionupdate`/`compositionend`、`focusin`/`focusout`、经编辑器归属过滤的 `scroll`、`resize`、`visibilitychange`），不使用 `setInterval` 或后台常驻轮询定时器，空闲时零唤醒开销。
- 样式颜色与层级全部通过 `00-ui-a-tokens-and-icons.js` 的设计 Token 包装，`.zu-smooth-caret` 登记在 `ZU_UI_ROOTS` 与 `00-boot-state-i18n.js` 启动自清选择器中，通过 `scripts/check_ui_consistency.py --check`。

## 5. 验收场景

1. 默认配置下启动或首次加载时 `state.smoothCaret === 1`，聚焦 `v4-composer-input` 后生成 `.zu-smooth-caret` 且 `data-zusage-caret-visible="1"`、`transform` 为设备像素对齐的 `translate3d(...)`。
2. 选区非折叠（`isCollapsed === false`）或失焦时自绘光标隐藏（移除 `data-zusage-caret-visible` 与 `data-zusage-smooth-caret`）。
3. 在设置面板取消勾选或设置 `localStorage["zusage3.smoothCaret"] = "0"` 后，所有 `.zu-smooth-caret` 节点与属性立即移除，恢复原生光标。
4. 热重载换代（`stale()` / `zuCaretDispose()`）后，旧代事件监听、定时器、样式表与光标节点全部清理干净。
5. `python3 sync_plugin.py`、`python3 scripts/check_ui_consistency.py --check` 及 `tests/overlay-smooth-caret.test.cjs` 全部通过。
