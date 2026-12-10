# 性能守卫与对照

- habitat-core perf guard：100 次连续落体（每次数值积分+边界求解）全部 <80 帧收敛、
  总耗时有界（<2s，vm 级）、全程无 NaN——见 tests/overlay-pet-habitat-core.test.cjs 末例
- Runtime 纪律（P2-04）：稳定布局物理帧零 DOM 查询（habGeom 缓存，失效事件驱动刷新）；
  静止时无独立物理 rAF（拖拽/落体结束即停车）；隐藏态停车沿用现有 hidden 门
- 100 次点击换款/开关切换/会话切换的 Electron 级压力对照：**未执行**（真机验收同因搁置），
  已在 electron-validation.md 声明
