# 架构：Pure Core + Runtime Adapter

```
05-pet-physics-core.js（既有，复用 zuPetPhysStepSpring 注入）
        ▼
05-pet-habitat-core.js（新增·纯函数：状态机/边界/地面/收敛/历史校验/时段池；
  零 DOM·零 window·零 document·零 localStorage·零真实时钟·springFn 注入）
        ▼
05-pixel-mascot.js（Runtime 接线：habGeom 几何缓存、habPhase 状态机驱动、
  habFinishGesture 幂等统一出口、zuMascotDisposeHabitat 语义的 habitatCleanup、
  几何失效钩子 habGeomInvalidateFor ← AdjustStage）
```

## 接口契约（Phase 2 冻结）
- zuHabBounds(hostRect, inputTop, vpW, vpH, w, h) → {minX,maxX,minY,maxY,ok}
- zuHabSolveBounds(phys, bounds, restitution) → phys（位置回界内；仅外向速度法向反转）
- zuHabGroundY(lift, queueLift, bounds) → groundY（越界夹回）
- zuHabSpringStep(phys, tx, ty, springFn, preset, dtSec, bounds) → phys
- zuHabDropSettled(phys, groundY) → bool（1.2px/50 容差）
- zuHabValidHistory(x, y, bounds, sx, sy) → {x, y, restored}
- zuHabGestureNext(phase, event) → phase（IDLE/PRESSED/DRAGGING/DROPPING/SQUASHING/DISPOSED）
- zuHabPickMode(customIdx, habitats) → mode

## 坐标体系
Stage Layout（宿主布局 rect）→ 未变换基准锚点（bx/by=down 时 rect−off）→
物理局部坐标（habSpring.x/y）→ Constraint Solver → Render Transform（round 写入）。
持久化坐标=收敛后 habOff。禁止用含 transform/scale 的 DOM rect 反推物理基准：
物理帧只读 habGeom 缓存（失效事件驱动刷新）。
