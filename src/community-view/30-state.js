    /* ---------- 最小状态 ----------
       phase: loading | ready | empty | error；generation 是在途代次：每次取数自增，
       回包携带的代次不等于当前值就是迟到结果，直接丢弃不覆盖新状态。
       lang 跟语言走（zcSetLang 写），lastError 存最近一次错误码（空串表示无错），
       lastErrorKind 存该错误的 kind（T040 读链错误文案按 kind 映射，空串表示未知），
       lastErrorRetryAt 存失败回包的恢复时刻（epoch 毫秒，限流错误视图与韧性条倒计时算 MM:SS
       用；null 表示无，成功与重新取数时清空），currentIssue 存当前选中话题号（T042 ZC.select
       写、null 表示未选；T043 详情消费）。
       degraded／listSource 是降级回源口径的动态键（跨路契约：48-filters 在回包结算时写入——
       degraded 真值＝本次展示的是降级缓存，listSource＝"cache"｜"network"；50-shell 的韧性条
       据此显隐「缓存于」徽标，读取侧对布尔与降级负载两种形态都守卫）。 */
    var ZC_STATE = { phase: "loading", lang: "zh", lastError: "", lastErrorKind: "", lastErrorRetryAt: null, currentIssue: null, generation: 0 };
    var ZC_STATE_SUBS = [];
    function zcSetState(patch) {
      Object.keys(patch).forEach(function (key) {
        ZC_STATE[key] = patch[key];
      });
      ZC_STATE_SUBS.slice().forEach(function (notify) { notify(); });
    }
    function zcOnState(notify) {
      ZC_STATE_SUBS.push(notify);
      return function () {
        var at = ZC_STATE_SUBS.indexOf(notify);
        if (at >= 0) ZC_STATE_SUBS.splice(at, 1);
      };
    }
