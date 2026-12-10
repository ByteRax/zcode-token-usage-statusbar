# 测试报告

基线：134/134（v743 时代受影响面）
终态：**184/184 绿**（+habitat-core 11、+runtime 7、+main 合流新增 PE 批等 32）

执行命令：
```
node --test tests/overlay-pixel-mascot.test.cjs tests/overlay-mascot-physics.test.cjs \
  tests/overlay-mascot-envfx-feed.test.cjs tests/overlay-pet-env-fx.test.cjs \
  tests/overlay-pet-env-ui.test.cjs tests/overlay-pet-config-core.test.cjs \
  tests/overlay-ui-token-wraps.test.cjs tests/overlay-ui-tokens.test.cjs \
  tests/overlay-pet-habitat-core.test.cjs tests/overlay-pet-habitat-runtime.test.cjs \
  tests/pet-config.test.cjs tests/pet-companion-config.test.cjs
```
QUICK PASS（check_all --quick）；构建产物与双镜像一致（build_overlay + sync 镜像 cp + ui_lab_build）。
新增分片：05-pet-habitat-core.js（分片计数 90→91，test_plugin_package 已更新）。
