    /* ---------- 详情栏、抽屉与范围选择器（界面分册 §10、§16、§17）---------- */
    .sa-detail { grid-column: 2; grid-row: 1; display: flex; flex-direction: column; min-height: 0; overflow-y: auto; background: var(--sa-card); border-left: var(--sa-line) solid var(--sa-border); scrollbar-width: thin; scrollbar-color: var(--sa-border-strong) transparent; }
    .sa-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 8px 10px 8px 14px; border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-detail > * { min-width: 0; }
    .sa-detail-title { flex: 1 1 auto; min-width: 0; font-weight: 600; }
    .sa-detail-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 12px; }
    .sa-detail-thumb { position: relative; display: flex; align-items: center; justify-content: center; aspect-ratio: 16 / 10; overflow: hidden; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-thumb); cursor: zoom-in; }
    .sa-detail-thumb.sa-not-previewable { cursor: default; }
    .sa-detail-name { font-size: 1.17em; font-weight: 600; overflow-wrap: anywhere; }
    .sa-detail-sub { margin-top: 2px; color: var(--sa-muted); overflow-wrap: anywhere; }
    .sa-props { display: flex; flex-direction: column; gap: 6px; }
    .sa-prop { display: flex; justify-content: space-between; gap: 10px; }
    .sa-props dt { color: var(--sa-muted); white-space: nowrap; }
    .sa-props dd { min-width: 0; text-align: right; overflow-wrap: anywhere; }
    .sa-detail-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
    .sa-detail-actions .sa-btn { min-height: 30px; }
    .sa-detail-actions .sa-btn-span { grid-column: 1 / -1; }
    .sa-detail-note { color: var(--sa-faint); font-size: .92em; text-align: center; }
    /* 已变动文件的内联确认（动作分册 §9）：占满动作区一整行，问题加确认 / 取消 */
    .sa-ask { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-md); background: var(--sa-soft); }
    .sa-ask-text { color: var(--sa-fg); overflow-wrap: anywhere; }
    .sa-ask-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .sa-refs { display: flex; flex-direction: column; gap: 2px; padding-top: 10px; border-top: var(--sa-line) solid var(--sa-border); }
    .sa-refs-title { margin-bottom: 4px; font-weight: 600; }
    .sa-refrow { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 6px 4px; border-radius: var(--sa-r-sm); cursor: pointer; background: transparent; border: 0; text-align: left; }
    .sa-refrow:hover { background: var(--sa-hover); }
    .sa-refrow > div { flex: 1 1 auto; min-width: 0; }
    .sa-refrow .sa-icon { color: var(--sa-faint); }
    .sa-refname { display: block; font-weight: 500; }
    .sa-refmeta { color: var(--sa-muted); font-size: .92em; }
    .sa-reftag { margin-left: 5px; padding: 0 4px; border: 1px solid var(--sa-border); border-radius: var(--sa-r-xs); color: var(--sa-muted); font-size: .83em; font-weight: 400; white-space: nowrap; }
    .sa-loading { padding: 8px; color: var(--sa-muted); text-align: center; }
    .sa-refs-more { margin-top: 6px; }

    /* 中屏与窄屏：详情变成带遮罩的抽屉（焦点进入、Esc 关闭）；窄屏铺满 */
    .sa-drawer-mask { position: fixed; z-index: 20; inset: 0; background: var(--sa-scrim); }
    .sa-app[data-sa-detail="drawer"] .sa-detail { position: fixed; z-index: 21; top: 0; right: 0; bottom: 0; width: min(380px, 100vw); border-left: var(--sa-line) solid var(--sa-border-strong); box-shadow: var(--sa-shadow); }
    .sa-app[data-sa-width="narrow"][data-sa-detail="drawer"] .sa-detail { width: 100%; }

    .sa-picker { position: fixed; z-index: 30; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--sa-scrim); }
    .sa-picker-dialog { display: flex; flex-direction: column; width: min(520px, 100%); max-height: min(78vh, 640px); overflow: hidden; border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-xl); background: var(--sa-card); box-shadow: var(--sa-shadow); }
    .sa-picker-head { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; padding: 10px 10px 10px 8px; border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-picker-title { flex: 1 1 auto; min-width: 0; font-weight: 600; }
    .sa-picker-sub { color: var(--sa-muted); font-size: .92em; }
    .sa-picker .sa-search { margin: 10px 12px 6px; flex: 0 0 auto; }
    .sa-picker-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 8px 8px; scrollbar-width: thin; scrollbar-color: var(--sa-border-strong) transparent; }
    .sa-pickrow { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 6px 8px; border-radius: var(--sa-r-md); cursor: pointer; }
    .sa-pickrow:hover { background: var(--sa-hover); }
    .sa-pickrow[aria-disabled="true"] { color: var(--sa-disabled); cursor: not-allowed; }
    .sa-pickrow[aria-disabled="true"]:hover { background: transparent; }
    .sa-pickicon { display: inline-flex; color: var(--sa-accent); }
    .sa-pickrow[aria-disabled="true"] .sa-pickicon { color: var(--sa-disabled); }
    .sa-picktext { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; }
    .sa-pickname { min-width: 0; }
    .sa-pickmeta { color: var(--sa-muted); font-size: .92em; }
    .sa-pickrow .sa-btn { flex: 0 0 auto; min-height: 24px; padding: 1px 7px; font-size: .92em; }
    .sa-picker-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 8px 12px; border-top: var(--sa-line) solid var(--sa-border); }
    .sa-picker-error { flex: 1 1 auto; min-width: 0; color: var(--sa-danger); }
