# herdr-app-quota

Show remaining AI agent quota from [`quota-cli`](https://github.com/pinkpixel-dev/quota) directly inside **Herdr App** (`0.1.21+`):

- **Agents sidebar (`quota-side`)**: two-line rows showing compact remaining quota (e.g. `5h 98% · Wk 35%`) under each supported agent, color-coded by remaining percentage, with reset countdowns in tooltips and a quick refresh button.
- **Spaces sidebar (`quota-side`)**: tooltips show remaining quota when every reportable pane in a space runs the same provider (matching `quota/herdr-plugin`'s uniform-workspace rule).
- **Pane headers (`quota-pane`)**: compact clickable quota badge on supported agent panes that opens the Quota panel.
- **Tab bar & background poller (`quota-tabs`)**: **Quota** panel button next to Files and Changes (with a low-quota dot below 20%), command palette actions, and a single shared poller backed by `quota-cli usage --json`.
- **Detail panel (`quota-panel`)**: **Open | All** filter, **Full | Compact** view, per-window progress bars and reset countdowns, stale-cache notices, and a collapsible unavailable/not-signed-in diagnostics section.

Supported agents match `quota-cli` (`quota/herdr-plugin`): Claude, Codex, Cursor, Antigravity, Grok, Kiro, Kimi Code, and OpenCode Go. (`gemini` is intentionally excluded because Gemini Code Assist CLI uses a different OAuth client from Antigravity.)

## Prerequisites

Install [`quota-cli`](https://github.com/pinkpixel-dev/quota/tree/main/quota-cli) first:

```bash
cargo install quota-cli
```

Verify it works:

```bash
quota-cli usage
```

All reads performed by `quota-cli` are strictly read-only against each agent CLI's local credentials.

## Install

```bash
git clone <this-repo> herdr-app-quota
cd herdr-app-quota
./scripts/install.sh install
```

The installer:

1. Checks that `herdr-app` is installed and refuses to overwrite shipped or unmanaged files.
2. Detects `quota-cli` (via `QUOTA_CLI_BIN`, `PATH`, `~/.local/bin`, or `~/.cargo/bin`) and writes `mods/quota-panel/local.json`.
3. Atomically copies `layouts/quota.json` and the four `mods/quota-*` folders (with no symlinks).
4. Runs `herdr-app check` on all four mods and rolls back automatically if any check fails.
5. Records every installed path in `~/.config/herdr-app-quota/install.manifest`.

Switch to the layout in Herdr App:

```bash
herdr-app do layout.switch '{"name":"quota"}'
```

Uninstall cleanly:

```bash
./scripts/install.sh uninstall
```

Check status:

```bash
./scripts/install.sh status
```

## Optional Keybinding

`keys.json` contains an opt-in fragment for the `quota` layout (the installer does **not** edit your existing `~/.config/herdr-app/keys.json`):

```json
{
  "layout:quota": {
    "ctrl-shift-q": "quota-tabs.toggle-quota"
  }
}
```

Merge that section into `~/.config/herdr-app/keys.json` if you want `Ctrl+Shift+Q` to toggle the Quota panel.

## Settings > Look Options

While the **Quota** layout is active, Settings > Look exposes all standard `main` options plus:

- **Quota in sidebar** (default: on) — show inline remaining quota under supported agents.
- **Quota in pane header** (default: on) — show compact quota badges in pane headers.
- **Low-quota alerts** (default: off) — send a notification when an open agent drops below 20%, 10%, or 5% remaining.

## Optional Config (`mods/quota-panel/local.json`)

The installer writes `binary` automatically. Desktop-launched `herdr-app` processes often do not inherit shell proxy variables (`http_proxy`, `https_proxy`, etc.), so `scripts/install.sh` also captures any set proxy or provider-home variables into `env`:

```json
{
  "binary": "/home/user/.local/bin/quota-cli",
  "ttlMs": 120000,
  "env": {
    "http_proxy": "http://127.0.0.1:7890",
    "https_proxy": "http://127.0.0.1:7890"
  }
}
```

## Development & Tests

```bash
npm test
for m in quota-tabs quota-side quota-pane quota-panel; do
  herdr-app check "./mods/$m"
done
```

## Troubleshooting

- **"quota-cli not found"**: install `quota-cli` or pass `QUOTA_CLI_BIN=/path/to/quota-cli ./scripts/install.sh install`.
- **Blank quota under an agent**: open the **Quota** panel and switch to **All**, then expand **Unavailable / not signed in** to see the exact diagnostic from `quota-cli`.
- **Rate / refresh cadence**: polling skips network calls entirely when no supported agent pane is open and the Quota panel is closed; otherwise it refreshes every 120s (matching `quota-cli`). Click **Refresh** or press `r` in the Quota panel to force an immediate fetch.

## License

Apache-2.0.
