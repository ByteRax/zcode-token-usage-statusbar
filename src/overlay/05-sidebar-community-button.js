  /* ---------- 侧栏「社区讨论」导航入口（本分片＝T026：启用门控＋锚点定位） ----------
   * 开启（插件状态帧 community 投影）后，在本插件 insights 条目之后挂一枚独立导航按钮；
   * 挂载、点击、对账调度与清理是后续分片的活，本分片只提供纯查询函数，顶层零副作用。
   * 启用门控 zuCommunityNavEnabled：读 window.__zusagePluginState.community 最小布尔投影
   * （specs/community-bridge-contract.md §5.3），sidebarVisible 严格 === true 且 revision 为
   * 非负安全整数才算启用；帧缺失、null、类型不符（字符串 "true"、数字 1、负数、非整数或
   * 缺失的 revision）一律按「隐藏」处理。跨窗口旧帧淘汰（只接受更高 revision）由帧合并侧
   * 负责（00/01 分片先例），本函数只判传入或当前帧，不读 DOM。
   * 锚点定位 zuCommunityNavFindAnchor：宿主 nav.primary 槽在条目上渲染 data-extension-item=
   * <槽条目全局 ID>（宿主 NavPrimarySlot），本插件洞察条目的全局 ID 集中在 zuCommunityNavTarget。
   * 只做属性值严格全等（===）：不做子串包含、不做可见文字匹配、不做位置类选择器、不读 React
   * 内部字段；找不到锚点返回 null（挂载侧 fail-closed 不挂）。命中的元素即使 disabled 或
   * aria-hidden="true" 也原样返回——是否避开由挂载策略决定。scope 缺省 document，传入的
   * scope 只用于查询，不做任何写操作。
   * zuCommunityNavOwn：按 data-zusage-community-nav 查本模块自有导航按钮（后续分片挂载时
   * 打同一标记），供「100 次 reconcile 仅一个节点」类对账与清理识别。 */
  var ZU_COMMUNITY_NAV_ATTR = "data-zusage-community-nav";

  /* 锚点唯一标识：宿主为本插件 insights 条目生成的完整全局 ID（pluginId/localId）。 */
  function zuCommunityNavTarget() {
    return "zcode-token-usage-statusbar/insights";
  }

  /* 启用门控：state 缺省取 window.__zusagePluginState；显式传 null/损坏帧都算隐藏。纯函数。 */
  function zuCommunityNavEnabled(state) {
    var s = state === undefined
      ? (typeof window !== "undefined" ? window.__zusagePluginState : null)
      : state;
    return !!(s && s.community
      && s.community.sidebarVisible === true
      && Number.isSafeInteger(s.community.revision)
      && s.community.revision >= 0);
  }

  /* ---------- T066 未读提醒：导航按钮小圆点的门控 ----------
   * 读持久槽的未读位（00 分片 state.communityUnread，由 zuCommunityPrefMerge 按帧合并维护），
   * 不读 window.__zusagePluginState：整帧回填（01 分片）只回填 {sidebarVisible,revision} 两键，
   * 未读位只存在于槽与 state.communityUnread 里（T025 的「投影恒等于槽」不变式对布尔对成立，
   * 未读位是槽的伴生内存位，不进整帧）。切片沙箱没有 state 变量（typeof 守卫）→ 无圆点，
   * 既有用例零适配。纯读函数，零副作用。 */
  function zuCommunityNavUnread() {
    if (typeof state !== "undefined" && state && state.communityUnread === true) return true;
    return false;
  }

  /* 定位锚点：遍历 scope 下带 data-extension-item 的元素，返回属性值与本插件 insights
   * 全局 ID 严格全等的第一个（文档序）。找不到返回 null。 */
  function zuCommunityNavFindAnchor(scope) {
    var root = scope || (typeof document !== "undefined" ? document : null);
    if (!root || typeof root.querySelectorAll !== "function") return null;
    try {
      var items = root.querySelectorAll("[data-extension-item]");
      var target = zuCommunityNavTarget();
      for (var i = 0; i < items.length; i++) {
        /* 严格全等：其他插件同名条目、前后缀、大小写、首尾空白差异一律不认 */
        if (items[i].getAttribute("data-extension-item") === target) return items[i];
      }
    } catch (e) { }
    return null;
  }

  /* 本模块自有导航按钮查询（不创建节点）：挂载侧给按钮打 ZU_COMMUNITY_NAV_ATTR 标记。 */
  function zuCommunityNavOwn(scope) {
    var root = scope || (typeof document !== "undefined" ? document : null);
    if (!root || typeof root.querySelector !== "function") return null;
    try { return root.querySelector("[" + ZU_COMMUNITY_NAV_ATTR + "]"); } catch (e) { return null; }
  }

  /* ---------- T028 卸载口径：文档级持有引用计数（specs/community.md §3.2「关闭、销毁、热更新时
   * 移除自有节点与监听」）---------- 导航按钮是文档级单例、同代多实例共享同一 DOM 节点（实例闭包
   * 各持一份缓存），摘除时机按引用计数裁决：实例缓存从无到有（新建挂载或认领兄弟实例的节点）即
   * Hold 一次，从有到无（门控翻假摘除、外层抛弃、实例 dispose）即 Release 一次；计数归 0 的那个
   * 实例负责把本代节点从 DOM 摘掉——其前任实例 dispose 后其余实例仍恰一个节点且可点，最后一个
   * 持有者销毁后零残留。计数是进程级（每代一份闭包），跨代不共享：换代后旧代计数随旧代实例
   * dispose 收敛归 0，摘除只认本代节点（gen 属性核对由 12 分片 Dispose 侧做），不误伤新一代重建
   * 的节点。顶层零副作用不变：这里只有 var 计数与两个纯算术函数，读 DOM 与摘节点都在 12 分片。 */
  var zuCmtyNavHolders = 0;
  function zuCommunityNavHold() {
    zuCmtyNavHolders++;
    return zuCmtyNavHolders;
  }
  function zuCommunityNavRelease() {
    if (zuCmtyNavHolders > 0) zuCmtyNavHolders--;   /* 只减不欠：孤儿路径与迟到的卸载不得把计数打成负数 */
    return zuCmtyNavHolders;
  }
