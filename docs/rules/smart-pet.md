# 智能伙伴 3.0（Pet 3.0）规则
行为契约由 `tests/pet-*.test.cjs` 与 `tests/overlay-pet-*.test.cjs` 守护，这里只留检查抓不住的两条。

- 主进程分发器：未授权上下文 cfg()/deps 为 undefined；子服务互调走 petBhvExtSubCall，读配置/依赖只经 petBhvExtSubCtx(ctx,key)，回执按闭包 requestId 匹配。
- 渲染端：新增被动请求一律 timeout=0 无看门；不得上调 `tests/overlay-lifecycle.test.cjs` 的计时器棘轮钉值来放行新计时器。
