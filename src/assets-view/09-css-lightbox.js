    /* ---------- 预览浮层（界面分册 §15）---------- */
    .sa-lightbox { position: fixed; z-index: 40; inset: 0; display: flex; align-items: center; justify-content: center; padding: 14px; background: var(--sa-scrim); }
    .sa-dialog { display: flex; flex-direction: column; width: min(100%, 1000px); max-height: 94vh; overflow: hidden; border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-xl); background: var(--sa-card); box-shadow: var(--sa-shadow); }
    .sa-dialoghead, .sa-dialogfoot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 8px 12px; }
    .sa-dialoghead { border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-dialogfoot { flex-wrap: wrap; border-top: var(--sa-line) solid var(--sa-border); }
    .sa-dialoghead-text { min-width: 0; }
    .sa-lb-name { font-weight: 600; }
    .sa-lb-sub { color: var(--sa-muted); font-size: .92em; }
    .sa-dialogfoot-group { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .sa-lb-zoom { min-width: 3.6em; color: var(--sa-muted); text-align: center; }
    .sa-lb-body { position: relative; flex: 1 1 auto; min-height: 0; height: min(65vh, 560px); overflow: auto; background: var(--sa-thumb); overscroll-behavior: contain; outline: none; }
    html[data-sa-width="narrow"] .sa-lb-body { height: 56vh; }
    .sa-lb-stage { display: flex; align-items: center; justify-content: center; min-width: 100%; min-height: 100%; }
    .sa-preview-img { display: block; max-width: none; max-height: none; user-select: none; -webkit-user-drag: none; cursor: grab; }
    .sa-preview-img.sa-dragging { cursor: grabbing; }
    .sa-preview-text { align-self: stretch; width: 100%; margin: 0; padding: 14px 16px; white-space: pre-wrap; word-break: break-all; font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: .92em; line-height: 1.6; }
    .sa-lb-meta { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 20px; color: var(--sa-muted); text-align: center; }
    .sa-lb-meta .sa-icon { color: var(--sa-tone, var(--sa-tone-other)); }
    .sa-lb-props { display: flex; flex-direction: column; gap: 4px; text-align: left; }
    .sa-lb-props dt { color: var(--sa-faint); }
    .sa-lb-props dd { min-width: 0; text-align: right; overflow-wrap: anywhere; }
    .sa-lb-note { position: absolute; top: 8px; left: 50%; max-width: calc(100% - 24px); padding: 2px 10px; transform: translateX(-50%); border-radius: var(--sa-r-full); background: var(--sa-tag-bg); color: var(--sa-muted); font-size: .92em; pointer-events: none; }
    .sa-lb-status { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 24px; color: var(--sa-muted); text-align: center; }
    .sa-lb-status .sa-icon { width: 2em; height: 2em; stroke-width: 1.25; }
    .sa-lb-status.sa-error { color: var(--sa-danger); }
    .sa-lb-spin { animation: sa-spin 1s linear infinite; }
  </style>
</head>
<body>
<script>
  (function () {
    "use strict";
