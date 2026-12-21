<div align="center">

# ZCodeBox Desktop Enhancement Toolkit

**Model speed, token usage, context and plan quota — at a glance.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Windows](https://img.shields.io/badge/-Windows-0078D6?logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTAsMEgxMS4zNzdWMTEuMzcySDBaTTEyLjYyMywwSDI0VjExLjM3MkgxMi42MjNaTTAsMTIuNjIzSDExLjM3N1YyNEgwWm0xMi42MjMsMEgyNFYyNEgxMi42MjMiLz48L3N2Zz4%3D)](https://github.com/ByteRax/zcode-token-usage-statusbar) [![macOS](https://img.shields.io/badge/-macOS-000000?logo=apple&logoColor=white)](https://github.com/ByteRax/zcode-token-usage-statusbar) [![Linux](https://img.shields.io/badge/-Linux-FCC624?logo=linux&logoColor=black)](https://github.com/ByteRax/zcode-token-usage-statusbar)
[![QQ 群](https://img.shields.io/badge/QQ-129554306-12B7F5?logo=qq&logoColor=white)](https://qm.qq.com/q/l43Xj8P7mE) [![微信](https://img.shields.io/badge/%E5%BE%AE%E4%BF%A1-ByteRax-07C160?logo=wechat&logoColor=white)](#-community)

A community toolkit for [ZCode](https://zcode.z.ai) desktop that puts generation speed, token usage, context fill, plan quota and handy helpers right in your interface (marketplace name: **ZCode Token Usage Statusbar**).

English · [简体中文](README.md)

![ZCodeBox speed status bar promo](docs/promo/promo.en.webp)

The cover uses cropped screenshots from ZCode desktop. Interface labels in the live captures are in Chinese.

</div>

## Quick start

### What you need

- **ZCode desktop app**: Windows and macOS are supported (Linux has basic path and permission support, not tested on every distro).
- **Python 3.8+**: System Python works out of the box — **no extra Python packages or Node.js required**.
- **Optional MCP queries**: `token_usage` requires **ZCode 3.19.0+**. Older builds still work with the status bar, `/usage` command and CLI.
- **Context Insights**: Requires **ZCode 4.0+**.

### Installation

This project uses a standalone user-level skill `zcode-statusbar-install` (installed under `~/.zcode/skills/zcode-statusbar-install/`, or `%USERPROFILE%\.zcode\skills\zcode-statusbar-install\` on Windows): it verifies its own archive SHA256 first, then installs, updates, repairs, diagnoses, or uninstalls the plugin following the official installer contract, relaying errors as is without ever restarting ZCode automatically.

Send this message directly to ZCode to install the skill and install or update the plugin:

```text
Please install or update the user-level skill zcode-statusbar-install: fetch zcode-statusbar-install-skill.zip, skill-bootstrap.py, and zcode-statusbar-install-skill.manifest.json from an official ByteRax/zcode-token-usage-statusbar release, verify version and SHA256 per docs/SKILL-INSTALL.md, validate before installing into ~/.zcode/skills/; then have it install or update the local ZCode token usage statusbar plugin, verify against the actual installer output, do not restart ZCode automatically, do not skip errors.
```

If `zcode-statusbar-install` is already installed on your machine, simply send:

```text
Please use the zcode-statusbar-install skill to install or update the local ZCode token usage statusbar plugin, verify against the actual installer output, do not restart ZCode automatically, do not skip errors.
```

> **Note**:
> - The GitCode mirror route requires local [Git](https://git-scm.com/downloads).
> - Installing the bar modifies ZCode's `app.asar`, so proceed only if you trust this project. **Quit ZCode completely** (from the menu or tray, not just closing the window) and reopen it after installation.
> - For offline verification steps, security boundaries, and CLI details, see the [standalone skill guide](docs/SKILL-INSTALL.md) and [user guide](docs/user-guide.md#独立安装维护技能) (Chinese).

If the bar is still missing after restarting, run `/zusage-doctor` in a new session for a read-only check-up; to ask ZCode to investigate further, send:

```text
Please investigate why the status bar or toolbar chips from https://github.com/ByteRax/zcode-token-usage-statusbar are missing. Check whether the plugin is enabled, installation succeeded, the actual loaded path is correct, and the relevant switches are on. Ask for my confirmation before modifying client files. If a report is needed, prepare redacted reproduction steps and a diagnostic summary, then wait for my approval before submitting to https://github.com/ByteRax/zcode-token-usage-statusbar/issues. Do not upload credentials or complete local logs.
```

### Mobile remote control page

In the browser you use for remote control, [install the regular userscript](https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js) with a userscript manager such as Tampermonkey. In the desktop status bar, open **⚙ → Maintenance → Mobile remote control** and turn on **Push status bar data to Remote Control**, which is off by default. You can also copy the **Regular userscript URL** there. Then enable ZCode’s built-in **Mobile remote control** and open `https://zcode.z.ai/remote/`.

The script link points to the asset of the latest official Release and is updated together with desktop plugin releases. Use it with a desktop plugin that supports the same relay protocol. See the corresponding Release notes for availability in official desktop channels. For setup, data boundaries and troubleshooting, see the [mobile remote control page guide (Chinese)](docs/user-guide.md#移动端远程控制页面). Upgrading from an older version: the old script's update URL no longer works — remove the old script in your userscript manager and reinstall it from the link above.

### Troubleshooting, automatic repair and uninstall

ZCode updates can overwrite the patch. Keep the plugin enabled and **start or resume a session** to trigger auto-repair, then fully quit and reopen ZCode.

- **ZCode won't update on macOS**: this happens when a legacy status-bar version re-signed `ZCode.app`; current versions never re-sign it. If yours was re-signed, upgrade ZCode once manually — download the latest version from the [ZCode website](https://zcode.z.ai) and install it over the old copy. See [Manually upgrading ZCode on macOS](docs/user-guide.md#mac-上手动升级-zcode) (Chinese).
- **Manual repair / reinstall**: Run `/install-overlay` in a new session.
- **Read-only check-up**: Run `/zusage-doctor` in a new session to see what is wrong and how to fix it.
- **Clean uninstall**: ① Turn off auto-update in ⚙ → ② Run `/uninstall-overlay` in chat → ③ Uninstall the plugin in **Settings → Plugins → Installed** → ④ Quit ZCode completely and reopen it (see the [full uninstall guide](docs/user-guide.md#彻底卸载) (Chinese)).

More docs: [Installation guide](docs/user-guide.md#插件安装) (Chinese) · [Updates & upgrades](docs/user-guide.md#更新与客户端升级) (Chinese) · [Feature illustrations](docs/features.md) (Chinese) · [Quota support matrix](docs/quota-support-audit.md) (Chinese) · [Architecture & data](docs/design-notes.md) (Chinese) · [Development & releases](docs/maintaining.md) (Chinese) · [Tests](tests/README.md) (Chinese)

---

## Feature overview

Click a preview to open it full size. Live captures show the Chinese UI. Previews marked “Demo” use sample data.

| Feature | What it does | Screenshot |
|---|---|---|
| **Speed V3 & history trends** | Follows the active window/pane with thinking/tool timers and output speed; hover to filter per-model speeds, shares, calendar heatmaps and bar charts across 4 scopes × 5 time ranges | <a href="docs/promo/features/live/status-bar.webp"><img src="docs/promo/features/live/status-bar.webp" width="224" alt="Speed V3 & history trends"></a> |
| **Three bar styles & layout** | Switch between Default (in-card), Pill (floating capsule) and Compact (toolbar speed chip) styles with alignment, drag reordering and priority folding into `···`; Pill style can merge into the native composer status capsule row via "Pill layout" — capsules sit shoulder-to-shoulder with system ones, ordered by the "ZCode native capsules" anchor with optional ✂ dividers | <a href="docs/promo/features/live/pill-bar.webp"><img src="docs/promo/features/live/pill-bar.webp" width="224" alt="Three bar styles & layout"></a> |
| **Turn & session breakdowns** | Tracks current-turn and whole-session tokens, cache hit rates, request counts, first-token latency and per-model breakdowns (sortable model table on hover) independently across windows, split panes and side chats | <a href="docs/promo/features/live/session.webp"><img src="docs/promo/features/live/session.webp" width="224" alt="Turn & session breakdowns"></a> |
| **Project total & cross-project view** | Aggregates cross-session tokens, turns, total request time, average speed and per-model costs (sortable tables on hover) for the current workspace, or switch to All Projects to compare workspaces | <a href="docs/promo/features/live/project.webp"><img src="docs/promo/features/live/project.webp" width="224" alt="Project total & cross-project view"></a> |
| **Usage detail center** | Each stat card header has an icon button on the right (tooltip: "Usage details") opening a panel with seven tabs: overview, per-request list, model/session/project rankings, cost breakdown and trends - paginated, searchable, sortable, with a today / 7/30/90-day or custom range (up to 1 year). The trends tab is available in the Today / This session / Current project / All projects scopes (hourly buckets for ranges up to 48 hours, local calendar-day buckets beyond; a yesterday-same-time comparison is included only when the range exactly covers today's local calendar day); the overview tab offers P50/P95 via "Compute distribution"; tabs other than Overview can export currently loaded rows to CSV / JSON locally from the footer (over 5000 rows exports the first 5000 with an on-screen truncation notice, not an in-file note); card layout has three density levels (Compact / Standard / Detailed) in ⚙. Remote sessions unsupported; older host builds need a full restart first |  |
| **Tool calls & error monitor** | Counts tool invocations in the session and lights up a red error badge on failures; hover for per-tool call counts, cumulative duration and error counts | <a href="docs/promo/features/live/tools.webp"><img src="docs/promo/features/live/tools.webp" width="224" alt="Tool calls & error monitor"></a> |
| **Per-answer rate line** | Appends a compact summary line under each completed reply: model, output speed, time to first token, output tokens, duration, peak speed and est. cost (also in subagent panes) | <a href="docs/promo/features/live/reply-rate.webp"><img src="docs/promo/features/live/reply-rate.webp" width="224" alt="Per-answer rate line"></a> |
| **Git status** | Shows current branch, ahead/behind status, changed files and line counts; summarizes subdirectory repos if not in a repo root, and tracks managed worktree sessions automatically. Read-only, never modifies your repo | <a href="docs/promo/features/live/git.webp"><img src="docs/promo/features/live/git.webp" width="224" alt="Git status"></a> |
| **System status** | Optional 8th cell (enable in ⚙): local CPU, memory and free disk space with color warnings when running low; monitors only the machine running ZCode | <a href="docs/promo/features/en/system.webp"><img src="docs/promo/features/en/system.webp" width="224" alt="System status"></a><br><sub>Demo</sub> |
| **Plan quota & multi-provider sources** | Displays plan usage, reset times or balance next to the context button, with an option to show remaining percentages. Several sources can be shown at once in the status bar (turn on the Plan quota switch under Item order & priority, then check the extra providers right under that row — up to 16, reorderable; the current model's plan comes first and same-named accounts are told apart as GL1/GL2; the toolbar and the floating panel show the current plan only — see [multi-source quota monitoring](docs/user-guide.md#多来源额度监控) (Chinese)). Supports GLM, Start Plan, Qianwen, DeepSeek, OpenCode Go, R4 Coder, StepFun and more (see [quota matrix](docs/quota-support-audit.md) (Chinese)). Sources not yet verified with a real account carry an "Experimental" badge; MiniMax, Kimi, CommandCode, Qianwen and Ollama Cloud activate only after you switch them on in ⚙ (a saved key alone is not enough); a source that keeps failing is paused and offers "Retry now" ([user guide](docs/user-guide.md#配置) (Chinese)) | <a href="docs/promo/features/live/quota.webp"><img src="docs/promo/features/live/quota.webp" width="224" alt="Plan quota & multi-provider sources"></a> |
| **Reset-card badge** | Shows available quota reset cards and expiry countdowns for signed-in ZCode accounts, with per-card expiry and recent reset history on hover | <a href="docs/promo/features/live/reset-card.webp"><img src="docs/promo/features/live/reset-card.webp" width="224" alt="Reset-card badge"></a> |
| **Account hub (off by default)** | Save each ZCode sign-in as a local snapshot, switch accounts with one click after confirmation (ZCode restarts) and roll back; the title-bar capsule and the ⚙ section compare plan quota, reset cards and 7-day usage across saved accounts ([guide](docs/user-guide.md#账号管家), zh-CN) | — |
| **Model picker peak-factor badges** | Shows current-window quota multipliers (e.g., `0.67×` / `2.00×`) on GLM Coding Plan model rows; hover for peak (Mon–Fri 14:00–18:00) and off-peak rates | <a href="docs/promo/features/en/peak-factor.webp"><img src="docs/promo/features/en/peak-factor.webp" width="224" alt="Model picker peak-factor badges"></a><br><sub>Demo</sub> |
| **Pull model list & probing** | Pulls model lists for custom providers and plan sources in one click; tests connectivity and reasoning effort and fills missing context/output limits (probing sends minimal requests and may use quota) | <a href="docs/promo/features/en/model-pull.webp"><img src="docs/promo/features/en/model-pull.webp" width="224" alt="Pull model list & probing"></a><br><sub>Demo</sub> |
| **Prompt enhance & history** | ✦ button next to the model picker rewrites your draft; hover to view recent enhancement records (original vs. enhanced text, tokens and duration) or configure a dedicated model. Optional "session context" (off by default): turning it on authorizes the current and fallback enhancement providers, and clicking ✦ also sends the last few completed user/assistant turns of the current session so the model understands references like "as discussed above" (see the [user guide](docs/user-guide.md#提示词增强会话上下文) (Chinese)) | <a href="docs/promo/features/en/prompt-enhance.webp"><img src="docs/promo/features/en/prompt-enhance.webp" width="224" alt="Prompt enhance & history"></a><br><sub>Demo</sub> |
| **Estimated cost** | Hover turn, session, project, daily or subagent totals to see estimated API cost at public list prices, with USD (`$`) / CNY (`¥`) switching; for reference only, not a bill | <a href="docs/promo/features/en/estimated-cost.webp"><img src="docs/promo/features/en/estimated-cost.webp" width="224" alt="Estimated cost"></a><br><sub>Demo</sub> |
| **Context Insights & Context** | ZCode 4.0+: view cross-session tokens, estimated costs, model details and errors in Context Insights; inspect the current session’s composition, turns and compaction history in Context, or use `/context`. Ported from [dsh-context](https://github.com/bowenliang123/dsh-context) | <a href="docs/promo/features/live/context-insights.webp"><img src="docs/promo/features/live/context-insights.webp" width="224" alt="Context Insights panel"></a> |
| **Enhanced context button** | Adds a progress ring, warning colors and percentage directly on the native context button without taking a status-bar slot | <a href="docs/promo/features/live/context-ring.webp"><img src="docs/promo/features/live/context-ring.webp" width="80" alt="Enhanced context button"></a> |
| **Context breakdown details** | Adds estimated token counts to each category in the Context Capacity popover; hover items for plain-language tips, file paths and cache hit-rate details (toggleable in ⚙) | <a href="docs/promo/features/live/context-breakdown.webp"><img src="docs/promo/features/live/context-breakdown.webp" width="224" alt="Context breakdown details"></a> |
| **One-click compaction & divider stats** | Sends `/compact` after confirmation in the context panel without touching your composer draft, and annotates timeline compaction dividers with before/after context drop and duration | <a href="docs/promo/features/live/compact.webp"><img src="docs/promo/features/live/compact.webp" width="224" alt="One-click compaction & divider stats"></a> |
| **Adjustable auto-compaction threshold** | Set when auto-compaction triggers (30–99% or token count like `100k`) in ⚙ → General; leave blank for engine default. Supports bundled engines only; first activation requires a new session or restart | <a href="docs/promo/features/live/auto-compact.webp"><img src="docs/promo/features/live/auto-compact.webp" width="224" alt="Adjustable auto-compaction threshold"></a> |
| **Project quick-open & full paths** | Adds "Open in Finder / File Explorer" to local project context and "⋯" menus; shows clickable full paths in the project-edit dialog | <a href="docs/promo/features/en/project-folder.webp"><img src="docs/promo/features/en/project-folder.webp" width="224" alt="Project quick-open & full paths"></a><br><sub>Demo</sub> |
| **Custom project icons** | Set an Emoji or a built-in Lucide icon for local projects (hundreds of curated picks, Chinese/English search, one-click reset): shown consistently in the sidebar, the project editor, the Composer project menu and project management; right-click / "⋯" menu entry, master switch in ⚙ → General (saved settings are kept). First activation needs a full quit & restart of ZCode | ⚙ → General<br>Context-menu entry |
| **Wider search dialogs** | Expands search dialogs such as the command center so long titles and paths are easy to read | <a href="docs/promo/features/en/search.webp"><img src="docs/promo/features/en/search.webp" width="224" alt="Wider search dialogs"></a><br><sub>Demo</sub> |
| **Status phrase rotation** | Off by default; rotates customizable phrases (a built-in default pack and schedule presets) while thinking or generating, with working-time counter and estimated t/s speed | <a href="docs/promo/features/live/rotator.webp"><img src="docs/promo/features/live/rotator.webp" width="224" alt="Status phrase rotation"></a> |
| **Pixel Mascot** | Interactive pixel pets atop the composer card with **Duo / 4 Pets / 4 Pets + 3 Crabs / 5 Pets + 3 Crabs / All Off (new users start with GLM Xiaozhi)** modes (GLM Xiaozhi, Claude Crab, Gemini Cat, GPT White Dragon, DeepSeek Blue Whale, Mini Crab); Claude Crab & Mini Crabs feature **19 dual-layer sprite animations** inspired by [agy-claude-style](https://github.com/0DNANCY/agy-claude-style), supporting poking, 4-click tickling, 60s sleep, idle easter eggs, full-height drag physics, and polite popup clearance; plus a **Pet Library** for importing third-party Codex V1/V2 spritesheet pets via gallery install commands/links (Awesome Codex Pet / Petdex — parsed into a plan, never executed) or local ZIP files, verified and stored locally under `~/.zcode/zusage-pets/` with hover greeting waves, directional drag animations, V2 16-direction look-around, scaling and free window placement (no third-party or fan artwork shipped; first activation requires a full ZCode restart; see the [Pet Library guide](docs/user-guide.md#宠物素材库) (Chinese)); **Smart Companion** (a four-tab hub — Roster / Companion / Environment / Lab; companion behavior with work-mode status labels, idle chat, four care reminders, meme consent, do-not-disturb and sleep dreams, springy drag/slingshot/collision physics, quota moods, an always-local chat plus AI chat that only sends when you start it, single-city opt-in weather (Open-Meteo), system notifications and task-text consent off by default — see the [Smart Companion guide](docs/user-guide.md#智能伙伴陪伴行为聊天天气与通知) (Chinese)) | ⚙ → Pixel mascot |
| **SSH / WSL remote sessions** | Queries and displays usage independently for remote SSH or WSL sessions (requires deploying the query script on the remote; see [remote guide](docs/user-guide.md#远程会话) (Chinese)) | <a href="docs/promo/features/en/ssh.webp"><img src="docs/promo/features/en/ssh.webp" width="224" alt="SSH / WSL remote sessions"></a><br><sub>Demo</sub> |
| **Mobile remote control page** | Reuses the desktop status bar, tooltips and settings on the mobile remote control page via userscript, for local and WSL/SSH sessions (see [mobile remote control page guide](docs/user-guide.md#移动端远程控制页面) (Chinese)) | <a href="docs/promo/features/live/web-remote.webp"><img src="docs/promo/features/live/web-remote.webp" width="224" alt="Mobile remote control page"></a><br><sub>Desktop settings entry</sub> |
| **Subagent & workflow details** | Tracks background subagents and dynamic workflow cards separately; expands to show per-task model, status, speed and cost, plus inline t/s badges on Agent rows | <a href="docs/promo/features/en/subagents.webp"><img src="docs/promo/features/en/subagents.webp" width="224" alt="Subagent & workflow details"></a><br><sub>Demo</sub> |
| **Auto-update, changelog & doctor** | Supports GitHub / GitCode release channels, built-in release notes viewer, local hotfix preservation, restart-needed badge, one-click ZCode restart and `/zusage-doctor` check-up | <a href="docs/promo/features/live/update-notes.webp"><img src="docs/promo/features/live/update-notes.webp" width="224" alt="Auto-update, changelog & doctor"></a> |
| **Usage queries** | Run `/usage today` in chat, `python3 zusage.py days 7` in terminal, or call the `token_usage` MCP tool | <a href="docs/promo/features/en/usage-query.webp"><img src="docs/promo/features/en/usage-query.webp" width="224" alt="Usage queries"></a><br><sub>Demo</sub> |

Click the **⚙ gear icon** on the bar to switch [Default / Pill / Compact styles](docs/user-guide.md#状态条样式) (Chinese), reorder or hide cells, switch English/Chinese, set token units (10k/100M or K/M/B), and choose hover or click to open tooltips.

### How do I interact with the pets?

Choose your companions in **⚙ → Pixel mascot**. New users start with GLM Xiaozhi; saved choices are preserved. Pets appear above the composer, and you can also try their actions in the live preview in settings.

| Interaction | How to trigger it | Pet reaction |
|---|---|---|
| Poke | Click the left or right half of a pet. | The pet turns and reacts to that side. |
| Tickle | Click the same pet 4 times within 450 ms. | The pet wiggles happily. **GLM Xiaozhi only:** code sparkles appear for about 12 seconds. **Gemini Cat only:** a rainbow aura appears for about 12 seconds. |
| Make a pet angry | Click the same pet 6 times, with less than 3 seconds between clicks; avoid completing 4 clicks within 450 ms. | The pet briefly gets angry. A fast 4-click tickle resets the count first. |
| Drag and stack | Hold and drag a pet; release it above another companion. | The pet dangles and bounces on landing. Stack up to 5 tiers; removing a lower pet makes those above fall down. |
| Rainbow tower | Build a stack at least 3 pets high with Gemini Cat present. | **Gemini Cat only:** the cat displays a rainbow aura. |
| Sleep and wake | Leave the conversation idle for about 60 seconds; click a pet, type, or start a new reply. | The pet naps, then wakes when activity resumes. |
| Conversation companion | The AI is responding, finishes, or encounters an error. | Pets show thinking, working, happy, or worried states. During sustained thinking or tool execution, they occasionally walk or hop. |
| Type a command | Type `/plan`, `/goal`, `/learn`, `/compact`, `/team`, `/swarm`, or `/usage` in the composer. | Pets briefly switch to blueprint, goal, light bulb, cleanup, flag, or music actions; appearances vary by character. |
| Group surprises | Have at least two companions on stage and wait for a random idle event. | They may chase a laser dot together. **GPT White Dragon only:** the dragon may breathe fire while others react. Gemini Cat or the cowboy mini crab may jump toward a nearby companion. |
| Change the prop | Enable the day/night prop and click it on the right side of the composer. | Cycle through the lamp, lantern, and other props. |
| Preview actions | Click an action in the preview under ⚙ → Pixel mascot. | See the active pets' actions; exclusive effect buttons name the relevant pet. You can also poke and drag pets in the preview. |
| Right-click menu | Right-click a pet, or hover it and press Shift+F10 / the Menu key. | Opens the menu: chat with me, say a line, check quota, check weather, play an animation, sleep/wake, pause or resume companionship, settings, set as primary, send off. |
| Sleep and chat hotkeys | Hover a pet and press S / T. | S toggles sleep (a click while asleep only wakes it); T opens the chat window (local chat always works; AI requests are sent only when you send a message). |

Imported third-party pets (managed in **⚙ → Pixel mascot** under "My pets", sharing the 16-pet visible cap with built-in companions) also support hover greeting waves, directional drag animations (running, waving, jumping), V2 16-direction cursor look-around, 50%–150% scaling, and free placement anywhere inside the window (see the [Pet Library guide](docs/user-guide.md#宠物素材库) (Chinese) for import formats and asset license boundaries).

Smart Companion behavior, chat, weather and system notifications are described in the [Smart Companion guide](docs/user-guide.md#智能伙伴陪伴行为聊天天气与通知) (Chinese) (first activation or an upgrade requires a full ZCode restart; everything that uses the network, consumes model quota or shows system notifications is off by default).

## Resource & performance center

An optional extension of the existing system-status cell (CPU / memory / disk): expands local monitoring into three scopes — system / ZCode app / plugin — across 11 metrics (CPU, memory, storage, network, disk I/O, GPU, temperature, battery, processes, uptime, performance), with a top quick-glance component, a seven-tab hover card (including runtime cost monitoring for dynamic themes), per-item settings, an A/B measurement template and local diagnostic reports. Three entry points: the **⚙ → Resource & Performance Center** settings section, a top component embedded in the window's session header bar (controlled by that section's own "Enable Resource & Performance Center" switch; independent of the status bar's System status cell, so both can show at once), and the read-only `/resource-monitor status|report|benchmark|restore` command in chat.

Defaults and boundaries:

- The master switch is the center's own "Enable Resource & Performance Center" switch (on by default — turn it off in that section if you don't need it; independent of the status bar's System status cell). When enabled the center is **observe-only by default**: read-only sampling and display; all 9 regular + 4 experimental host-protection patches are off by default, the persistent diagnostic log is off by default, and no telemetry is added or uploaded.
- The system scope contains the app and the app may contain the plugin; scopes are **never summed**. Plugin and host share processes — CPU / memory that cannot be attributed is shown as "unavailable", and missing values are never faked as 0.
- The ZCode app scope covers the whole process tree (main process, renderers, GPU, Agent, MCP and the task processes they spawn). On macOS it also shows the app's own network traffic, physical disk reads/writes and GPU time share; Linux has process-tree disk I/O only, and Windows falls back to the Electron processes alone.
- Platform capability matrix: verified on macOS; Linux / Windows degrade per platform capability and are **not individually verified on real machines**.
- The feature makes no out-of-the-box performance claims; whether to enable protection patches and what they gain should be measured on your own device following the A/B protocol printed by `/resource-monitor benchmark`.

See the [user guide](docs/user-guide.md#资源与性能中心) (Chinese) for details.

## Where these numbers come from

- **Usage & cost**: Read locally from ZCode's SQLite database (read-only); updates when each request finishes, not character by character.
- **Generation speed**: Estimated from text changes while generating, then replaced with measured speed after completion. See [data semantics](docs/user-guide.md#数据如何计算) (Chinese).
- **Context & quota**: Context prefers ZCode's native button; plan quotas are queried directly from providers rather than guessed from local tokens. Hovering the context ring also adds "Tool call details" and "MCP details" entries under Usage remaining for quota, local call records and per-session breakdowns ([user guide](docs/user-guide.md#套餐额度消耗明细) (Chinese)); local records show what this machine called and are not deducted quota.

## WorkBuddy support (optional)

The same library can read **WorkBuddy** local usage and inject a status bar into its input card (via debug port only, without modifying program files or affecting ZCode):

```bash
python zusage.py host                 # check active host and DB paths
python zusage.py --host workbuddy now # query WorkBuddy once
```

See the [host adapter docs](docs/hosts.md#7-在-workbuddy-客户端里安装可选) (Chinese) for permanent setup and the WorkBuddy `/usage` plugin.

## Privacy and security

- **Unofficial plugin**: Modifies ZCode's `app.asar` to load UI enhancements; uninstalling removes only what the plugin added.
- **Query features only**: after `/uninstall-overlay` nothing in the program files is modified and the plugin runs in Zero-Patch mode — the context-insights extension, `/usage`, the MCP tool and `/zusage-doctor` keep working, and the first session gets a one-time mode notice.
- **Network usage**: Local SQLite queries stay offline. Network requests happen only for plan quota/reset cards (including opening the quota details, and the opt-in MCP quota snapshot recording), 12-hour price/FX table sync, plugin updates, prompt enhance/probing (with "session context" enabled, which itself authorizes the current and fallback enhancement providers, enhance requests additionally carry the last few completed turns of the current conversation), explicit online pet-library installs (connects only to allowlisted gallery hosts, never executes pasted commands, sends no credentials or telemetry, and keeps assets locally in `~/.zcode/zusage-pets/`), Smart Companion weather lookups you start yourself after granting consent (Open-Meteo geocoding and forecast endpoints only, over HTTPS and with no credentials), Smart Companion chat messages you send yourself (they go to the selected model's provider and consume model quota), or opt-in remote sessions and usage pushes to the remote control page. Each feature can be turned off independently.
- **What prompt enhance sends**: by default only the composer draft. Turning on "session context" authorizes the current and fallback enhancement providers to receive the last few completed user/assistant turns of the current session, with no second per-destination confirmation (tool logs, project files, memories and attachment bodies are never read; remote and subagent panes are unsupported; the settings-page test always sends the draft only). The switch and legacy compatibility consent records live in the `enhance_context` field of `config.json` in the runtime directory (no keys); enhancement history stores only metadata and the before/after texts. History goes to the actual enhance provider, which may differ from the chat provider and adds usage and latency. This change supports hot reload; an old loader or bootstrap still requires a full ZCode restart.
- **Usage pushes to the remote control page**: Only an explicit `mobile_relay.enabled: true` enables status-bar data pushes through ZCode's official relay. The channel has no end-to-end encryption, so the relay server can read the payload. Downstream data includes the current remote session ID and numeric statistics, plus today’s and project aggregates from that session’s host. These aggregates may include contributions from other sessions. Payloads exclude conversation text, workspace paths and credentials. Upstream data contains only display preferences and generation counters. This switch does not affect the host's built-in remote-control messages.
- **Debug port**: Opens local Chromium debug port `9229` by default for debugging and QA (never expose to public networks). Set `ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT=1` before launch and restart completely to disable.
- **Credentials**: Keys saved in ⚙ are stored locally in `quota-secrets.json` (0600 permissions) and never logged; ZCode sign-in tokens are decrypted in memory only; SSH passwords and key passphrases are never read.
- **Not a bill**: Estimated costs and quota chips are for reference only, not billing statements.

## FAQ

**Why did the bar disappear after a ZCode update?**

- Client updates overwrite `app.asar`. Keep the plugin enabled, **start or resume a session** to trigger auto-repair, then **fully quit and reopen ZCode**. [Detailed steps →](docs/user-guide.md#zcode-升级后状态条消失) (Chinese)

**Why don't the numbers change continuously?**

- Stored usage updates after each completed request reaches the database; during generation, only the estimated speed updates.

**Can it show how much money I spent?**

- Not an official bill, but hovering usage totals shows estimated API cost at public list prices; supported plans also show remaining quota or balance directly.

[More troubleshooting →](docs/user-guide.md#排查) (Chinese)

## 💬 Community

- QQ group: **129554306** ([join link](https://qm.qq.com/q/WXuISJK3ug))
- WeChat: add **ByteRax** and ask for an invite

<p>
  <img src="docs/contact/qq-group.webp" width="200" alt="QQ group QR code" />
  &nbsp;&nbsp;
  <img src="docs/contact/wechat.webp" width="200" alt="WeChat QR code (ByteRax)" />
</p>

## Help improve ZCodeBox

Contributions are welcome: fix bugs, improve documentation, develop extensions or share suggestions. Thanks to everyone contributing code, diagnosing problems, testing versions and supporting the project.

<p align="center">
  <a href="https://github.com/ByteRax/zcode-token-usage-statusbar">
    <img src="https://contrib.rocks/image?repo=ByteRax/zcode-token-usage-statusbar" alt="ZCodeBox code contributors" width="100%">
  </a>
</p>

## Star History

If ZCodeBox is useful to you, consider [starring the repository](https://github.com/ByteRax/zcode-token-usage-statusbar).

[![Star History Chart](https://api.star-history.com/svg?repos=ByteRax/zcode-token-usage-statusbar&type=Date)](https://www.star-history.com/#ByteRax/zcode-token-usage-statusbar&Date)

## License and disclaimer

### Open-source license

This project is released under the [MIT License](LICENSE).

Some interface icons are adapted from [Lucide](https://lucide.dev) (ISC License).

### Acknowledgements and third-party licenses

- This project originates from [xhwxt/zcode-token-usage-statusbar](https://github.com/xhwxt/zcode-token-usage-statusbar) (MIT, Copyright (c) 2026 xhwx); thanks to the upstream author and community.
- The performance observation and selected host-protection strategies of the Resource & Performance Center reference the design of [ck-ys/zcode-lagfix](https://github.com/ck-ys/zcode-lagfix) (MIT, Copyright (c) 2026 ck-ys); with thanks. The implementation here is this project's own independent code. The full upstream license text and the migration inventory are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) at the repository root.
- The information architecture of the settings panel's upstream/inspiration credits and the hot-reload note in the update section references the design of [RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism) (GPL-3.0-only, Copyright (c) RMvdesi); with thanks. This project borrows only the presentation form and wording, implements it independently, **copies none of its source code and takes on no GPL obligations**, and does not list that project's own upstream projects. The upstream license text and the scope of the reference are recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) at the repository root.
- The **Pixel Mascot** feature (Claude Crab's 19 dual-layer sprite animations, idle easter eggs, full interaction state machine, and polite clearance) references [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style); with thanks (full upstream license notes in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
- The **Pet Library** sprite frame tables, interaction parameters and gallery command parsing reference [bfjnbvf/kimi-code-monitor](https://github.com/bfjnbvf/kimi-code-monitor) (MIT, Copyright (c) 2026 十叶) and [legeling/awesome-codex-pet](https://github.com/legeling/awesome-codex-pet) (MIT, Copyright (c) 2026 Lingxiaotian); implemented independently with no gallery or fan artwork bundled or distributed (full notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
- The **Smart Companion (PC4)** unified physics (springy drag, throw, slingshot, collisions) concepts, the behavior state machine, and the consent/budget design of the weather and chat services reference [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT, Copyright (c) 2026 PC2005-cloud); the implementation here is this project's own independent code and ships none of its assets (full upstream license text in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) at the repository root).
- The **Market Quotes Center** is ported from [eacape/zcode-jin10-plugins](https://github.com/eacape/zcode-jin10-plugins) (MIT, Copyright (c) 2026 yong) and rewritten in this repository with zero npm dependencies; market data remains the property of its providers and is neither bundled nor redistributed (full notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

### Disclaimer

- This is a **community-maintained, unofficial enhancement plugin**, not authorized or endorsed by ZCode. ZCode's name, trademarks and official resources belong to their respective rights holders.
- The project modifies `app.asar` to load enhancement code and relies on client internals, page DOM structure and selected engine patches. **Compatibility with every future ZCode version is not guaranteed.** Client updates may break features or require adaptation; assess the risks before production use.
- The software is provided "as is", without express or implied warranties. See the [MIT License](LICENSE) for the full terms and limitations of liability.
