# Quota

The Herdr App (`main` 0.1.21) window with live remaining-quota visibility powered by `quota-cli`. Supported agent rows in the left sidebar display their compact remaining quota beneath the title, agent pane headers show a clickable quota pill, the tab bar adds a **Quota** button after Files and Changes with a low-quota dot below 20%, and a dedicated right-hand **Quota** panel breaks down every window with progress bars and reset countdowns.

## What you see

- **Left sidebar (`quota-side`, 268 px, min 44, max 480):**
  - Same top search/sidebar-toggle bar, Spaces list, Agents list, and machine/settings footer as `main`.
  - **Agents heading:** adds a compact `13 px` refresh icon (`mods/quota-side/refresh.svg`) that spins while `quota.snapshot.busy` is true.
  - **Supported agent rows (expanded):** when cached quota data exists and **Quota in sidebar** is on, rows expand from `30 px` to `44 px` to show a second `10.5 px` line (`line_height: 13px`) with the compact token (e.g. `5h 98% · Wk 35%`), colored green (`ansi2`, >=50%), yellow (`ansi3`, >=20%), or red (`ansi1`, <20%), dimmed to 65% when stale.
  - **Collapsed rail & space tooltips:** hover tooltips append `Provider: 5h 98% left (resets in 4h 58m) · ...` (or the provider error when unavailable). Spaces only show a quota tooltip when every reportable pane in the space uses the same provider.
- **Tab bar (`quota-tabs`, 46 px):**
  - Same tab strip as `main`, plus a **Quota** toggle button (`mods/quota-tabs/quota.svg`) after Files and Changes.
  - When any open supported agent has a window below 20% remaining, a `6 px` dot appears on the Quota button (`ansi3` for <20%, `ansi1` for <5%).
- **Pane headers (`quota-pane`, 32 px):**
  - Same header as `sheet-pane`, plus a clickable `19 px` quota pill (`11 px`, radius `5 px`) before the status mark when **Quota in pane header** is on. Respects `program_background` contrast ink on full-screen alternate-screen programs.
- **Right panel (`quota-panel`, 368 px, min 280, max 900, bare inside `panel-body`):**
  - Header (`32 px` bare, `42 px` framed): **Quota** title, count badge, and **Open | All** segmented toggle.
  - Body: fatal error banner when `quota-cli` fails/is missing; provider cards in **Full** mode (icon, name, optional account label, open-pane count, aligned monospace window label + `6 px` progress bar + `N% left` + short reset countdown, optional note/cached status/diagnostic callout) or single-line **Compact** mode; in **All** mode, a collapsible **Unavailable / not signed in (N)** list at the bottom.
  - Footer (`40 px`): `Updated HH:MM` / `Refreshing…`, **Full | Compact** toggle, and **Refresh** button (`r` shortcut when focused).

## How it behaves

- Clicking the **Quota** tab-bar button selects `quota` in `panel-body` and shows `panel`; clicking again hides it. Clicking a pane header's quota badge opens the **Quota** panel.
- The tab bar owns background polling via `QuotaPoller` (checked every 5 s while the window is visible). It runs `quota-cli usage --json` only when forced, when a newly opened supported provider has no cached record or error yet (with a 15 s failure cooldown), or when at least one supported pane is open (or the Quota panel is shown) and the snapshot is older than 120 s.
- If `quota-panel` is mounted without `quota-tabs`, it falls back to running its own `QuotaPoller` when no fresh heartbeat exists in `shared("quota.pollerOwner")`.
- `quota-cli` returning exit code `1` with stdout `"[]"` (zero providers signed in) is handled as an empty state with per-provider errors parsed from `stderr`.
- Temporary provider failures preserve the previous record marked `stale: true`; errors indicating missing local credentials evict the cached entry.
- `keys.json` offers an opt-in `"layout:quota"` binding (`ctrl-shift-q` -> `quota-tabs.toggle-quota`).
- Layout options in Settings > Look keep all 4 `main` options and add `quota_in_sidebar` (default `true`), `quota_in_pane_header` (default `true`), and `quota_alerts` (default `false`). When `quota_alerts` is on, crossing below 20%, 10%, or 5% remaining emits a toast with `action: { name: "quota-tabs.open-quota" }`.

## Built from

- `layouts/quota.json`: cloned from `main` (`0.1.21`), rewriting `sheet-side` -> `quota-side`, `sheet-tabs` -> `quota-tabs`, `sheet-pane` -> `quota-pane`, and adding `{ "id": "quota", "type": "block", "content": { "mod": "quota-panel", "props": { "bare": true } } }` to `panel-body`.
- `mods/quota-tabs/`: cloned from `sheet-tabs`, adds `poller.js`, `model.js`, `quota.svg`, Quota button, palette entries (`quota-tabs.open-quota`, `quota-tabs.refresh-quota`), and `nextCommand()` handlers (`open-quota`, `toggle-quota`, `refresh-quota`).
- `mods/quota-side/`: cloned from `sheet-side`, adds `model.js`, `refresh.svg`, two-line agent quota rows, uniform-space quota tooltips, and Agents-header refresh button.
- `mods/quota-pane/`: cloned from `sheet-pane`, adds `model.js` and clickable quota pill.
- `mods/quota-panel/`: new focusable mod with `model.js`, `poller.js`, `quota.svg`, Open/All & Full/Compact persisted views, and standalone polling fallback.
- External CLI: `quota-cli usage --json` (read-only against local agent CLI credentials). No network calls happen directly in JS; `quota-cli` fetches from provider endpoints.
- Provider icons: reuses Herdr App's shipped `icons/{claude,codex,cursor,antigravity,grok,kiro,kimi,opencode}.svg` with exact `tint` flags (`cursor`, `grok`, `opencode` tinted; others full color).

## Watch out

- Every mod keeps its own real copy of `model.js` (and `poller.js` in `quota-tabs` / `quota-panel`) with no symlinks, because Herdr App only resolves module imports inside each mod folder. `tests/layout.test.js` enforces byte-for-byte parity.
- All timers, `cx.spawn` calls, `nextCommand()` loops, and `setShared()` writes in `init()` are guarded by `if (!checking())` so `herdr-app check` runs cleanly with zero warnings.
- `shared("workspace.panels")` defaults to `["files", "changes"]`; `quota-tabs` explicitly appends `"quota"` so the Quota button stays visible.
- `gemini` is intentionally not mapped to `antigravity` because they use different OAuth clients.
- `quota-cli` is not bundled; install it with `cargo install quota-cli`.

## Done when

- `npm test` passes all unit tests (`tests/model.test.js`, `tests/poller.test.js`, `tests/layout.test.js`).
- `herdr-app check` exits 0 with zero warnings for all four mods (`quota-tabs`, `quota-side`, `quota-pane`, `quota-panel`).
- `./scripts/install.sh install` succeeds against a Herdr App home (with `local.json` written when `quota-cli` is detected), `./scripts/install.sh status` reports installed files, and `./scripts/install.sh uninstall` removes every manifest-recorded entry cleanly.
