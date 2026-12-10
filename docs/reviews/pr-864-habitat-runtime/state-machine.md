# 手势状态机

```
IDLE ──down──▶ PRESSED ──move 越阈──▶ DRAGGING ──up/cancel/blur──▶ DROPPING
  ▲              │ un-up（轻点）                        │触地（y≥ground−2 & vy>软阈记录冲击）
  │              ▼                                     ▼收敛（1.2px & vy<50）
  └──────────── IDLE ◀──done── SQUASHING ◀──touch── （单次纵向 Q 弹）

任意相 ──dispose/cleanup──▶ DISPOSED（终态；幂等）
```

- 轻点（PRESSED 未越阈 up）＝点击换款一次（Runtime 处理）
- DROPPING 中再抓取：清 habDrop、habPhase 回 PRESSED、视觉位置连续（无瞬移）
- SQUASHING 中再抓取：清 scale 残留、恢复位置连续
- 异指针 pointerId：habFinishGesture 幂等拒绝（不影响当前手势）
- lostpointercapture：纳入取消出口（重入安全：dragSt 已空即返回）
