/* RaxBox 2.1 · W4（04-WORLD「自主伙伴」六物种专属动作）：物种脚本目录——纯数据＋纯选择函数。
 * 每条链都是「接近→动作→反馈→恢复」四相（intent.phase：approach→act→[deliver→act2]→feedback→recover），
 * 由 10-snow-physics 的 intentStep 按原物理步执行：移动、接触、脚印与全部特效都在物理层；本分片只读
 * physics 组装的 ctx（每区域可达目标索引、篝火/风/冰场等运行时标量），不持对象引用、不耗主随机流
 * （rand＝伙伴独立流）。数目 0 兼容：没有伙伴就没有决策拍，脚本永远不会被触发。
 *
 * 效果（physics 的 applyIntentEffect 按 effect 分发，物理层独占坐标与接触）：
 *   ball-push   企鹅推球（球获一次沿推方向的滚动分量）
 *   tree-shake  麋鹿触枝抖落雪（triggerTreeShake 既有物理特效）
 *   roll-build  姜饼人滚小球＋堆雪人（createBall＋spawnBuddySnowman 既有入口）
 *   gift-take   小精灵取礼物（既有的 splice＋carriedGift 通道）
 *   gift-hang   小精灵挂礼物上树（hangGiftOnTree 既有入口）
 *   celebrate   庆祝（既有 cheerT 通道）
 * 姿态只写既有 pose 通道（hopY/tilt/pawSwing/scaleX/scaleY）＋ intent.pose 供 A04 渲染层选帧；
 * 缺额外骨骼不做新骨架（渲染原创补帧是 A04 的事）。 */
var ZU_SPECIES_POSES = ["push", "slip", "sniff", "reach", "roll", "curl", "paws", "stretch", "wave",
  "sleep", "skate", "tidy", "glance", "cheer", "tailWag", "take", "hang"];
/* 每物种的候选链（按优先序排列；cd＝冷却秒基线，active 档 ×ctx.cooldownMul 收短）。
 * want(ctx, b) → { targetKey, targetX, targetRegion, effect, effectArg, ttl } | null（拿不到＝这条链不可用）。
 * 冰场交接（buddyTransfer）不在这里：它走 IF §B.2 的 Core 仲裁链路，资格表是 zuLinkBuddyTransferable。 */
var ZU_SPECIES_ACTIONS = {
  penguin: [
    { id: "penguin-slide", priority: "game", cd: 26, pose: "push", actDur: 1.4, feedbackPose: "cheer", feedbackDur: 0.7, ttl: 14,
      want: function (ctx, b) { var ball = ctx.nearestBall(b.region, b.x, 300); return ball ? { targetKey: ball.key, targetX: ball.x, targetRegion: b.region, effect: "ball-push", effectArg: { ballId: ball.id }, ttl: 14 } : null; } },
    { id: "penguin-warm", priority: "ambient", cd: 40, pose: "paws", actDur: 2.2, feedbackPose: "stretch", feedbackDur: 0.8, ttl: 16,
      want: function (ctx, b) { var fire = ctx.fireIn(b.region); return fire && fire.lit ? { targetKey: fire.key, targetX: fire.x + 16, targetRegion: b.region, effect: null, ttl: 16 } : null; } },
    { id: "penguin-ice", priority: "ambient", cd: 50, pose: "skate", actDur: 1.6, feedbackPose: "cheer", feedbackDur: 0.6, ttl: 8,
      /* 上冰＝冰场冻结期的原地滑姿（不跨区域、不让 frozen 让出门控失效——只表演，不移动）。 */
      want: function (ctx, b) { return ctx.rinkFrozen ? { targetKey: null, targetX: b.x, targetRegion: b.region, effect: null, skipApproach: true, ttl: 8 } : null; } }
  ],
  puppy: [
    { id: "puppy-ball", priority: "game", cd: 22, pose: "sniff", actDur: 1.8, feedbackPose: "tailWag", feedbackDur: 0.9, ttl: 15,
      /* 发现小雪球→追逐嗅闻→叼回（物理层按 deliverX 方向连推）→摇尾；目标消失＝停下嗅闻（abort 语义在物理层）。 */
      want: function (ctx, b) { var ball = ctx.nearestBall(b.region, b.x, 280, 8); return ball ? { targetKey: ball.key, targetX: ball.x, targetRegion: b.region, effect: "ball-push", effectArg: { ballId: ball.id, deliver: true, deliverX: ctx.anchorOf(b.region, ball.x) }, ttl: 15 } : null; } }
  ],
  reindeer: [
    { id: "reindeer-tree", priority: "game", cd: 34, pose: "reach", actDur: 1.6, feedbackPose: "hopBack", feedbackDur: 0.7, ttl: 14,
      /* 接近装饰树→低头触枝→抖落雪→小跳退开；无树＝没有可用链（踏雪跨沟＝普通漫步）。 */
      want: function (ctx, b) { var tree = ctx.nearestTree(b.region, b.x, 320); return tree ? { targetKey: tree.key, targetX: tree.x + 16, targetRegion: b.region, effect: "tree-shake", effectArg: { treeId: tree.id }, ttl: 14 } : null; } }
  ],
  gingerbread: [
    { id: "gingerbread-snowman", priority: "game", cd: 42, pose: "roll", actDur: 2.6, feedbackPose: "cheer", feedbackDur: 0.9, ttl: 18,
      /* 寻找软雪→滚小球→堆雪人→庆祝；雪人达上限挥手离开（want 直接给 wave 分支）。 */
      want: function (ctx, b) {
        if (!ctx.snowmenEnabled) return null;
        if (ctx.snowmanCount(b.region) >= 4) return { targetKey: null, targetX: b.x, targetRegion: b.region, effect: null, pose: "wave", actDur: 1.2, skipApproach: true, ttl: 8 };
        var soft = ctx.softSpot(b.region, b.x);
        return soft !== null ? { targetKey: null, targetX: soft, targetRegion: b.region, effect: "roll-build", ttl: 18 } : null;
      } }
  ],
  polarBear: [
    { id: "polarbear-shelter", priority: "ambient", cd: 36, pose: "paws", actDur: 2.4, feedbackPose: "stretch", feedbackDur: 1.2, ttl: 18,
      /* 风雪增强→找背风处或篝火→搓掌取暖→伸懒腰；无火蜷缩（pose 由 want 标 curl）。 */
      want: function (ctx, b) {
        if (!(ctx.stormy || Math.abs(ctx.windNorm) > 0.5)) return null;
        var fire = ctx.fireIn(b.region);
        if (fire && fire.lit) return { targetKey: fire.key, targetX: fire.x + 18, targetRegion: b.region, effect: null, pose: "paws", ttl: 18 };
        var x = ctx.shelterX(b.region, b.x, ctx.windNorm);
        return x !== null ? { targetKey: null, targetX: x, targetRegion: b.region, effect: null, pose: "curl", ttl: 18 } : null;
      } }
  ],
  elf: [
    { id: "elf-deliver", priority: "game", cd: 30, pose: "take", actDur: 0.7, feedbackPose: "cheer", feedbackDur: 0.8, ttl: 20,
      /* 认领礼物→搬至树旁→放下点灯→退场（挑「旁边有树可挂」的礼物）；占用表保证禁止重复领取；
       * 无树可挂＝原平台整理（tidy 分支，礼物不领走——禁止把礼物搬离平台）。tidy 是「无可达成目标」
       * 的回退而不是演出：只吃 6s 短冷却（got.cd 覆盖），礼物/树一到位马上重试真正的搬运链。 */
      want: function (ctx, b) {
        if (!ctx.giftsEnabled) return null;
        var pair = ctx.giftWithTree(b.region, b.x);
        if (pair) return { targetKey: pair.gift.key, targetX: pair.gift.x, targetRegion: b.region, effect: "gift-take", effectArg: { giftId: pair.gift.id },
          deliver: { targetKey: pair.tree.key, targetX: pair.tree.x + 14, effect: "gift-hang", effectArg: { treeId: pair.tree.id }, stopAt: 12 }, ttl: 20 };
        return { targetKey: null, targetX: b.x, targetRegion: b.region, effect: null, pose: "tidy", actDur: 1.8, skipApproach: true, ttl: 8, cd: 6 };
      } }
  ]
};
/* 全体动作（打盹／看向思考中的输入框）排在物种链之后：都不占目标、不打断别人。 */
function zuSpeciesPropose(b, ctx, m, engine) {
  var table = ZU_SPECIES_ACTIONS[b.kind] || [];
  for (var i = 0; i < table.length; i++) {
    var tpl = table[i];
    if (ctx.t < (m.cooldown[tpl.id] || 0)) continue;
    var got = tpl.want(ctx, b);
    if (!got) continue;
    var intent = { action: tpl.id, species: b.kind, priority: tpl.priority, pose: got.pose || tpl.pose,
      feedbackPose: tpl.feedbackPose, feedbackDur: tpl.feedbackDur, actDur: got.actDur || tpl.actDur,
      targetKey: got.targetKey, targetX: got.targetX, targetRegion: got.targetRegion, effect: got.effect,
      effectArg: got.effectArg || null, deliver: got.deliver || null, skipApproach: got.skipApproach === true,
      stopAt: 10, approachSpeed: tpl.priority === "game" ? 1.35 : 1.0, ttl: got.ttl || tpl.ttl };
    if (intent.skipApproach) intent.phase = "act";   /* 原地表演：直接进动作相 */
    engine.cooldownSet(b, tpl.id, ctx.t, (got.cd || tpl.cd) * ctx.cooldownMul);
    return intent;
  }
  /* 打盹：空闲 90 秒后才允许（engine 记账，恢复错峰＝wakeAt 按 id 错开）；发呆态才睡。 */
  if (b.action === "idle" && engine.napEligible(b, ctx.t)) {
    var wakeAt = engine.napBegin(b, ctx.t);
    return { action: "nap", species: b.kind, priority: "ambient", pose: "sleep", actDur: Math.max(2, wakeAt - ctx.t),
      targetKey: null, targetX: b.x, targetRegion: b.region, effect: null, skipApproach: true,
      feedbackPose: "stretch", feedbackDur: 0.6, stopAt: 0, approachSpeed: 1, ttl: wakeAt - ctx.t + 2 };
  }
  /* 短暂看向思考中的输入框（≥25s 一次，0.8s）。 */
  if (ctx.aiPhase === "thinking" && engine.glanceEligible(b, ctx.t, ctx.aiPhase)) {
    engine.glanceBegin(b, ctx.t);
    return { action: "glance", species: b.kind, priority: "ambient", pose: "glance", actDur: 0.8,
      targetKey: null, targetX: ctx.composerX, targetRegion: b.region, effect: null, skipApproach: true,
      feedbackPose: null, feedbackDur: 0, stopAt: 0, approachSpeed: 1, ttl: 3 };
  }
  return null;
}
