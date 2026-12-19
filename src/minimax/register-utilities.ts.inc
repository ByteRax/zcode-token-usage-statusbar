  const root = ctx.session.root || ctx.session.cwd;
  const prices=ctx.state.get('prices');
  const actions = {
    onPress: async (target: 0 | 1 | 6) => {
      await startProbe({ sessionId, now: () => ctx.clock.now(), read: () => ctx.state.get('probe'),
        active: () => ctx.session.id === sessionId && ctx.state.get('page') === 'system',
        write: change => ctx.state.update('probe', change), invalidate: () => ctx.ui.invalidate(),
        after: (delay, fn) => ctx.clock.after(delay, fn),
        call: signal => ctx.mcp.call('minimax-usage', 'usage_summary', { scope: 'resources', session_id: sessionId, ...workspaceDriveArg(ctx.session.root || ctx.session.cwd) }, { signal }) }, target);
    },
    onSubmit: async (source: string) => {
      const values = parsePrices(source);
      if (ctx.session.id === sessionId) await ctx.state.update('prices', old => ({ sessionId,
        values: values ?? (old.sessionId === sessionId ? old.values : []), error: !values }));
    },
  };
  const marketActions = { onPress: async () => {
    if (ctx.session.id === sessionId) await ctx.state.set('prices', { sessionId, values: [], error: false });
  } };
  const extra = page === 'system' ? resourcePanel(snapshot, actions.onPress, async change => {
    if (ctx.session.id !== sessionId) return;
    try {
      const old = preferences(await ctx.store.get('display'));
      if (ctx.session.id === sessionId) await ctx.store.set('display', { ...old, sysmon: change(old.sysmon) });
    } catch { await failure(); }
  }) : page === 'market' ? marketPanel(prices.sessionId === sessionId ? prices : { sessionId, values: [], error: false },
    zh, actions.onSubmit, marketActions.onPress) : page === 'tools-extra' ? await utilities({
    id: sessionId, root, model: ctx.session.model, usage, query, version: ctx.plugin.version,
    modelButton: button('models', zh ? '读取当前会话模型记录' : 'Read session model history'),
    currentModel: () => ctx.session.model,
    active: () => ctx.session.id === sessionId && (ctx.session.root || ctx.session.cwd) === root,
    now: () => ctx.clock.now(), invalidate: () => ctx.ui.invalidate(), toast: message => ctx.ui.toast(message),
    get: key => ctx.store.get(key), set: (key, value) => ctx.store.set(key, value), remove: key => ctx.store.delete(key),
    keys: () => ctx.store.keys(),
    read: () => ctx.prompt.read(), fill: options => ctx.prompt.fill(options), complete: options => ctx.model.complete(options),
  }, zh) : undefined;
