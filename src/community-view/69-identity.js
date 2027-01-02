    /* ---------- 身份接线（主控 lead）----------
       页面登录态的唯一来源是 ZC.state.communityIdentity（"guest"｜"user:<login>"，与扩展侧
       community-auth 的 cacheKey() 同规格）；本分片是它的唯一生产写入点。此前各分片只读不写，
       页面恒按游客——这里把扩展回包里早已携带的身份并入状态：
       · 来源＝community_status（零 gh 的连接态快照 {auth, identityKey, identity}）：mount 恰读
         一次（单飞，桥缺席静默）；community_login（连接／断开，回包恒带 authSnapshot，失败也带）
         与 community_comment_verify（账号切换 switched:true → 补一次 status）的回包并入。
       · 读链补问（自动鉴权配套）：扩展侧读工具入口会先自动接入本机 gh（读请求带令牌），挂载时
         那次零 gh 快照可能早于接入落地而报 guest——首个读工具（ZC_IDENTITY_READS 白名单）回包
         结算后，若身份仍是 guest 且挂载快照已结算（pending 时不烧掉唯一机会），就补问恰一次
         community_status（同样零 gh，经既有 absorb 并入）；已是 user: 身份不补问，每次挂载至多
         补问一次。
       · 并入时机＝40-api 的 zcApiCall 在调用方 .then 之前钩 zcIdentityAbsorb：composer 连接成功
         回到确认框、55 的 zcMineConnect 成功后续取，两处零改动即可读到新身份。
       · 形状纪律＝zcIdentityKeyOf 白名单解析（identityKey 直取；auth==="connected" 且
         identity.login 合法 → "user:"+login；auth 有而 identityKey 缺 → "guest"）；形状不明返回
         null＝「不改」——宁可保留旧身份也不乱翻；失败回包无身份字段时同样不动。
       · 通知纪律＝等值零动作（不 zcSetState、零重画）；卸载复位不走 zcSetState（卸载途中不再
         通知其它模块），在途回包按挂载代次丢弃、不复活状态。
       纯度：零定时器、零观察器、零 DOM 监听、零存储；唯一网络是经 ZC.api.call 的
       community_status（桥工具，非直连）。接口面 ZC.identity = {refresh, keyOf, current} 供测试
       与后续分片使用。 */
    var ZC_IDENTITY = { gen: 0, live: false, pending: false, caught: false, gestures: 0, statusBaseline: undefined };
    /* FIX-015 账号隔离：手势代次（gestures）——login／oauth 回包真正改写身份时递增。
       community_status 是快照（非手势事实）：快照发出时记下手势基线（statusBaseline），
       回包在 40-api 钩子与本模块两条并入路径上都按「基线 === 当前手势代次」对账，不一致即
       丢弃——A 的迟到快照不得把身份翻回 A、退出后的迟到快照不得复活 user 身份。 */
    /* 读链补问白名单：扩展侧会先自动接入 gh 的读工具（首个回包结算后可能需要补一次身份快照）。
       community_status／login／oauth 自带身份并入，不在此列；community_status 工具恒零 gh 不变。 */
    var ZC_IDENTITY_READS = { community_list: 1, community_index: 1, community_detail: 1, community_comments: 1,
      community_activity: 1, community_search: 1, community_participation: 1, community_pull_entry: 1 };
    /* 身份键白名单：键形态 guest｜user:<login>（与 60-composer 的 zcComposerIdentityKey 同规格） */
    function zcIdentityKeyRe() { return /^(guest|user:[A-Za-z0-9-]{1,39})$/; }
    function zcIdentityLoginRe() { return /^[A-Za-z0-9-]{1,39}$/; }
    /* ---- 纯函数：扩展回包 → 身份键；null 表示「形状不明，不改」---- */
    function zcIdentityKeyOf(data) {
      var d = data && typeof data === "object" ? data : null;
      if (d === null) return null;
      if (typeof d.identityKey === "string" && zcIdentityKeyRe().test(d.identityKey)) return d.identityKey;
      if (d.auth === "connected" && d.identity && typeof d.identity === "object" &&
        typeof d.identity.login === "string" && zcIdentityLoginRe().test(d.identity.login)) {
        return "user:" + d.identity.login;
      }
      if (typeof d.auth === "string" && d.identityKey === undefined) return "guest";   /* 已断开等：auth 在而键缺 */
      return null;   /* auth 与 identityKey 都没有：宁可保留旧身份 */
    }
    /* ---- 写入：live 闸（卸载后的迟到回包不复活状态）＋等值零动作 ---- */
    function zcIdentityApply(key) {
      if (!ZC_IDENTITY.live) return;
      if (typeof key !== "string") return;   /* null＝形状不明：不动 */
      if (ZC_STATE.communityIdentity === key) return;   /* 等值：不 zcSetState、零重画 */
      zcSetState({ communityIdentity: key });
    }
    /* ---- 快照新鲜度（FIX-015）：community_status 回包在手势基线不符时按陈旧丢弃。
       40-api 钩子与本模块 refresh 两条并入路径共用同一判定；基线在快照发出时登记、
       并入（或作废）后清空。其他分片直发的 community_status（55-participation）在没有
       在途基线时按现状并入，行为不变。---- */
    function zcIdentitySnapshotStale() {
      var s = ZC_IDENTITY;
      return s.statusBaseline !== undefined && s.statusBaseline !== s.gestures;
    }
    /* ---- 并入：绝不抛、绝不改 result；name 白名单外零动作 ---- */
    function zcIdentityAbsorb(name, result) {
      try {
        var data = result && typeof result === "object" ? result.data : null;
        /* T061：community_oauth 的 authorized 回包带身份快照（identityKey），与 login／status 同款并入 */
        if (name === "community_login" || name === "community_status" || name === "community_oauth") {
          if (data && typeof data === "object") {
            if (name === "community_status") {
              /* FIX-015：基线不符＝手势已改写身份——陈旧快照丢弃；基线保持「投毒」直到下一次
                 快照发出（同一回包的两条并入路径都不得通过，手势前发出的其它快照同样作废） */
              if (zcIdentitySnapshotStale()) return;
              ZC_IDENTITY.statusBaseline = undefined;
            }
            var before = ZC_STATE.communityIdentity;
            zcIdentityApply(zcIdentityKeyOf(data));
            /* FIX-015：login／oauth 是用户手势事实，真正改写身份即推进手势代次
               （status 是快照不计数——它由 statusBaseline 在途对账管辖） */
            if (name !== "community_status" && ZC_STATE.communityIdentity !== before) ZC_IDENTITY.gestures += 1;
          }
        } else if (name === "community_comment_verify") {
          if (data && typeof data === "object" && data.switched === true) zcIdentityRefresh();   /* 账号切换：补一次快照 */
        }
        /* 读链补问：首个读工具回包结算后身份仍是 guest → 补问一次快照（扩展侧自动接入 gh 可能晚于挂载读） */
        if (ZC_IDENTITY_READS[name] === 1) zcIdentityCatchUp();
      } catch (e) { /* 身份并入失败不连累调用方 */ }
    }
    /* ---- 补问：每次挂载至多一次；挂载快照在途时不烧掉机会（等它结算后由下一个读回包触发）；
       卸载后零动作（迟到读回包不发新调用）。---- */
    function zcIdentityCatchUp() {
      if (!ZC_IDENTITY.live || ZC_IDENTITY.caught) return;
      if (ZC_IDENTITY.pending) return;
      if (ZC.identity.current() !== "guest") return;   /* 已是 user: 身份：不补问 */
      ZC_IDENTITY.caught = true;
      zcIdentityRefresh();
    }
    /* ---- 拉取：单飞（当前代次在途不重复发）；回包经 absorb；迟到回包按挂载代次丢弃；
       FIX-015：发出快照时登记手势基线，结算时两条并入路径都按基线对账——在途期间身份被
       login／oauth 手势改写（gestures 变化）则快照作废：A 的迟到快照不翻回旧账号、
       退出后的迟到快照不复活 user 身份 ---- */
    function zcIdentityRefresh() {
      var s = ZC_IDENTITY;
      if (s.pending) return;
      var gen = s.gen;
      var pending;
      try {
        pending = ZC.api.call("community_status", {});
      } catch (e) {
        return;   /* 桥缺席／调用被拒：静默，身份保持现状 */
      }
      s.statusBaseline = s.gestures;   /* FIX-015：快照基线＝发出时的手势代次 */
      s.pending = true;
      pending.then(function (res) {
        if (gen !== s.gen) return;   /* 卸载后的迟到回包：丢弃，不动新代次的单飞闸 */
        s.pending = false;
        zcIdentityAbsorb("community_status", res);   /* 陈旧判定在 absorb 内（与 40-api 钩子同规） */
      }, function () {
        if (gen !== s.gen) return;
        s.pending = false;   /* 失败不改身份（normalize 失败态无身份字段时 absorb 亦不动） */
      });
    }
    function zcIdentityMount() {
      ZC_IDENTITY.live = true;
      ZC_IDENTITY.caught = false;   /* 读链补问：每次挂载重新计一次 */
      zcIdentityRefresh();   /* 页面每次打开恰 1 次 community_status（零 gh） */
    }
    function zcIdentityUnmount() {
      ZC_IDENTITY.gen += 1;   /* 在途回包按挂载代次作废 */
      ZC_IDENTITY.live = false;
      ZC_IDENTITY.pending = false;
      ZC_IDENTITY.caught = false;
      /* 复位不走 zcSetState：卸载途中不再通知其它模块；重挂 mount 重新读取 */
      ZC_STATE.communityIdentity = undefined;
    }
    function zcIdentityInit() {
      ZC.identity = {
        refresh: zcIdentityRefresh,
        keyOf: zcIdentityKeyOf,
        /* 当前身份键：状态缺席（undefined／形状不明）按 "guest" */
        current: function () {
          var id = ZC_STATE.communityIdentity;
          return typeof id === "string" && zcIdentityKeyRe().test(id) ? id : "guest";
        }
      };
    }
    /* 登记位＝缺省追加（68-fgsync 之后、71-reading 之前）：逆序卸载 shell 最先、layout 最后的
       钉住面不破；reading 紧随 shell 卸载的次序也不受影响（identity 在 reading 之后卸载）。 */
    ZC.register("identity", { init: zcIdentityInit, mount: zcIdentityMount, unmount: zcIdentityUnmount });
