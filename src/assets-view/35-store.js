    /* ---------- 页面状态与订阅（界面分册 §8、§9）----------
       状态是一棵普通的对象树，改写一律经 set(补丁)：补丁里的键逐个与现值比较，变了的记进 changedKeys，
       再同步通知订阅者 fn(state, changedKeys)。嵌套对象（filters / references / picker / scope …）改写时
       由调用方给出新对象，不就地改。 */
    function saFreshState() {
      return {
        phase: "loading",
        snapshotStatus: "",
        generation: 0,
        scope: { kind: "", label: "", sessions: 0, membersComplete: true },
        capabilities: { actions: false, preview: false, manualScope: false },
        entry: { contextMenu: false },
        progress: null,
        snapshotCounts: null,
        collectionCounts: null,
        sessionOptions: [],
        sessionsComplete: true,
        sessionsLoading: false,
        filters: { type: "", query: "", session: "", source: "", time: "", status: "", archived: "include", agent: false, refs: false },
        sort: "recent",
        layout: "grid",
        width: "narrow",
        items: [],
        nextCursor: null,
        filteredCount: 0,
        listLoaded: false,
        listLoading: false,
        moreLoading: false,
        selectedId: "",
        fileActions: { pending: {}, ask: null },
        references: { items: [], nextCursor: null, loading: false, error: "" },
        groupsCollapsed: {},
        filterRowOpen: false,
        searchDraft: "",
        picker: { open: false, level: "projects", parentToken: "", parentLabel: "", items: [], nextCursor: null, loading: false, error: "", code: "", query: "" },
        helpOpen: false,
        stale: false,
        error: "",
        refreshing: false,
        updatedAt: 0,
        locale: "zh",
        theme: "dark"
      };
    }
    var saStore = {
      state: null,
      subs: [],
      init: function () {
        saStore.state = saFreshState();
        saStore.subs = [];
      },
      set: function (patch) {
        var state = saStore.state;
        var changed = {};
        var touched = 0;
        if (!state || !patch) return changed;
        Object.keys(patch).forEach(function (key) {
          if (!Object.is(state[key], patch[key])) {
            state[key] = patch[key];
            changed[key] = true;
            touched += 1;
          }
        });
        if (touched) saStore.subs.slice().forEach(function (fn) { fn(state, changed); });
        return changed;
      },
      subscribe: function (fn) {
        saStore.subs.push(fn);
        return function () {
          var i = saStore.subs.indexOf(fn);
          if (i >= 0) saStore.subs.splice(i, 1);
        };
      },
      dispose: function () {
        saStore.subs = [];
        saStore.state = null;
      }
    };
