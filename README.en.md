# NetMonitor

[中文](README.md) | **English**

> A five-color desktop status light for Clash Verge that checks whether your traffic is actually going through the proxy, not just whether a node responds.

A small always-on-top widget for Clash Verge / Clash Verge Rev users. It does not replace the dashboard — it answers one question at a glance: is the network usable right now, and is it safe?

![Five states](assets/preview.svg)

---

## Why

Most proxy status tools only measure node latency, which produces two failure modes:

- **Green light, direct connection.** The node is reachable, but the system proxy was switched off by another app, or TUN silently failed. The tool shows green while traffic leaks.
- **Red light, wrong diagnosis.** The node is down so the tool reports "everything offline", even though domestic sites still work through direct rules.

NetMonitor separates these into **two independent signals**:

| Signal | Question it answers | What failure looks like |
| --- | --- | --- |
| **Path capture** | Did the traffic enter the proxy pipeline? | Red: likely direct (silent leak) |
| **Egress connectivity** | Once inside, can it get out? | Yellow: proxy unusable, but not leaking |

Green is only shown when both pass. That bar is higher than most tools, and it is what makes green trustworthy.

## Features

- **Five meaningful states** — each color maps to a concrete action, no ambiguous gradients
- **Separate verification of capture and egress** — catches silent direct-connection leaks
- **Zero-subprocess heartbeat** — system proxy via Chromium's own resolver, TUN via interface enumeration, process liveness via pipe existence. A 10-second probe loop spawns no processes
- **Environment-agnostic discovery** — controller endpoint resolved through named pipe, Unix socket, then TCP; `mixed-port` read from the API instead of assuming 7897
- **Debounced transitions** — a single failed probe only dims the indicator; two consecutive failures are required to change state, so Wi-Fi roaming does not cause red-light flicker
- **Startup grace period** — 90 seconds of silence after launch, so booting up does not flash red before Clash starts
- **Failure counts** — the yellow state tells you `all 12 nodes timed out` versus `5/12 nodes timed out`
- **Non-sticky network-change notice** — blue appears only when you switch networks with TUN off, and fades after 3 minutes
- **Minimal footprint** — Electron is the only runtime dependency; no UI framework, no binary assets in the repo (the icon is generated at build time)
- **Diagnosable** — one click copies a full probe snapshot for issue reports

## States

| Color | Text | Meaning | What to do |
| --- | --- | --- | --- |
| Green | `profile · proxy healthy` | All probes passed | Nothing |
| Red | `likely direct / port unreachable` | Core not running, port not listening, neither TUN nor system proxy is on, or mode is DIRECT | Open the dashboard; traffic is probably going direct |
| Yellow | `proxy unreachable · domestic direct may still work` | Traffic enters the proxy but cannot exit | Switch node or check the subscription |
| Blue | `network changed · system proxy only (TUN off)` | You moved to another network with TUN off; some apps bypass the proxy | Enable TUN if needed; fades automatically |
| Gray | `unknown · stale data` | State unreadable, or no valid result for 45 seconds | Check the app or the network |

Priority order: **gray > red > yellow > blue > green**. Red outranks yellow because "proxy unreachable" still means traffic stays inside the pipeline, while "likely direct" is a silent leak.

## Requirements

| Item | Requirement |
| --- | --- |
| OS | Windows 10 / 11 (verified); macOS and Linux are wired up but untested on real hardware |
| Runtime | Node.js ≥ 18 (for development and packaging; not needed for the portable build) |
| Proxy client | Clash Verge / Clash Verge Rev (mihomo core) |
| Network | Reachability to `www.google.com` (primary) and `cp.cloudflare.com` (fallback) for the egress probe; both are configurable in source |

## Install and run

### Option 1: portable build

```bash
npm install
npm run pack
```

Output lands in `dist/NetMonitor-win32-x64/`. Double-click `NetMonitor.exe`; the whole folder can be moved anywhere, no installer and no Node runtime required.

> About 305 MB — that is the cost of bundling Electron. This is a functional build, not a distribution build. See "Known limitations" for the smaller alternatives.

### Option 2: run from source

```bash
git clone https://github.com/leeyper/NetMonitor.git
cd NetMonitor
npm install
npm start
```

If Electron downloads slowly, use a mirror:

```bash
# Windows (cmd)
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ && npm install

# macOS / Linux
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```

### Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Start the widget |
| `npm run check` | Run the full detection chain headlessly and print every probe fact |
| `npm test` | State machine unit tests — 15 cases across all gates and priorities |
| `npm run pack` | Build the portable folder |
| `npm run icon` | Regenerate the application icon |

## Usage

### Interaction

| Action | Effect |
| --- | --- |
| Click | Force an immediate probe |
| Double-click | Focus the Clash Verge window (activates the running instance, never spawns a duplicate) |
| Right-click | Menu: probe now / open dashboard / copy diagnostics / launch at login / always on top / dot only / quit |
| Drag | Move and remember position; resets to the bottom-right corner if it lands off-screen |
| Hover tray icon | Current node, port and latency |

### Launch at login

Toggle it in the right-click menu. It writes to `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (per-user, **no admin rights required**).

There is also a CLI switch that writes the setting and exits:

```bash
NetMonitor.exe --toggle-autostart
```

### Configuration

Created on first launch at `%APPDATA%\NetMonitor\config.json`:

| Key | Default | Description |
| --- | --- | --- |
| `displayName` | empty | Prefix for the status text; falls back to the active profile name |
| `autoStart` | `false` | Launch at login |
| `alwaysOnTop` | `true` | Keep window on top |
| `dotOnly` | `false` | Show a bare dot |
| `heartbeatSec` | `10` | Heartbeat interval (local probes only) |
| `egressSec` | `60` | Egress probe interval (generates real traffic) |
| `staleSec` | `45` | Threshold for the gray state |
| `startupGraceSec` | `90` | Startup grace period |
| `envNoticeMin` | `3` | How long the network-change notice stays before the baseline is rebuilt |

> When upgrading from an older build (application name `netwatch`), the existing `config.json` is copied over on first launch, so window position and network baseline survive the rename.

### Troubleshooting

```bash
npm run check
```

Prints the profile name, controller endpoint, inbound port, system proxy, TUN state, capture mode, default route, egress latency, plus the final verdict and reason code. Attach this output to any issue.

## How it works

### Probes

| Probe | Method | Interval |
| --- | --- | --- |
| Controller alive | `GET /version` over named pipe / Unix socket / TCP | 10s |
| Runtime config | `GET /configs` → `mode` / `tun.enable` / `mixed-port` | 10s |
| Current node | `GET /proxies` → group `now` and `history` | 10s |
| Inbound port | TCP connect to `127.0.0.1:mixedPort` | 10s |
| System proxy | `session.resolveProxy()` (Chromium resolver) | 10s |
| TUN interface | Enumerate interfaces, match name or `198.18.0.0/16` | 10s |
| Egress | CONNECT tunnel through mixed-port to `generate_204` | 60s |
| Network baseline | Default gateway + local subnets, used to detect network changes | 10s |

### Decision order

```
1. Startup grace period?              yes → gray (waiting, no alert)
2. Core confirmed not running?        yes → red R1
3. Core running, controller unreadable? yes → gray (unknown, not red, not green)
4. Data stale?                        yes → gray
5. Inbound port unreachable?          yes → red R2
6. Traffic not captured?              yes → red R3
7. Mode is DIRECT?                    yes → red R4
8. Egress probe failing?              yes → yellow
9. Network changed, TUN off, system proxy only? yes → blue
10. Otherwise                         → green
```

One semantic boundary worth spelling out: **"core not running" is red, not gray**. Gray means "we do not know"; red means "we know it is broken". The user action is completely different.

## Project structure

```
NetMonitor/
├── src/
│   ├── main.js             Electron main: window, tray, scheduling, autostart, diagnostics
│   ├── preload.js          Context-isolation bridge
│   ├── core/               No Electron dependency — testable and portable
│   │   ├── probe.js        All system and Clash interaction
│   │   ├── state.js        Pure state machine functions
│   │   ├── proxies.js      Picks the group actually carrying traffic (mode-aware)
│   │   ├── config.js       Config read/write
│   │   └── tray-icon.js    Tray icon PNG synthesized at runtime
│   └── renderer/
│       └── index.html      UI (no framework)
├── test/
│   ├── state.test.js       State machine unit tests
│   └── probe.test.js       Full-chain probe (requires Electron)
├── scripts/
│   ├── start.js            Cross-platform launcher (clears ELECTRON_RUN_AS_NODE)
│   ├── make-icon.js        Synthesizes app.ico in seven sizes
│   └── build.js            Packaging script
├── docs/
│   └── REQUIREMENTS.md     Requirements spec and design decisions
├── assets/
│   └── preview.svg         Five-state preview
└── .github/
    └── workflows/ci.yml    Unit test CI
```

Layering rule: `core/` must not depend on Electron, so it can be tested standalone and ported to another runtime. `main.js` only orchestrates.

## Known limitations

- **Size**: about 305 MB with the Electron runtime. Tauri 2 or C# WPF could bring the same feature set down to 5–15 MB, and `src/core/probe.js` could be reused as-is.
- **macOS untested**: the platform layer exists (config directory, Unix socket, `route -n get default`, `open` to focus the dashboard, `app.dock.hide()`), but it has not run on real hardware. The menu bar icon is still a colored dot, which has poor contrast on a dark menu bar and should become a template image.
- **Selector group counts**: manually selected groups usually do not health-check every node, so most nodes have no `history`. The yellow state then falls back to a text reason instead of a count; URLTest / Fallback groups report accurately.
- **Single-adapter assumption**: with multiple default routes, the first one in the `route` output wins. There is no egress-selection UI.

## FAQ

**Why not port 9097?**
Clash Verge Rev disables the TCP controller by default and uses the named pipe `\\.\pipe\verge-mihomo-production-<hash>`. The pipe name recorded in the config file can be stale, so the app enumerates pipes at runtime. You do not need to enable the external controller in Verge.

**What if the port is not 7897?**
It does not matter. `mixed-port` is read from `/configs` on every heartbeat.

**Double-click does nothing.**
The Clash Verge executable could not be located. The app tries common install paths, then the path of the running process. If it still fails, open an issue with your install location.

**`npm start` fails from the terminal.**
Some terminals inject `ELECTRON_RUN_AS_NODE=1`, which turns Electron into a plain Node process. `scripts/start.js` clears it.

**`Electron failed to install correctly`.**
The binary download was likely interrupted, and the postinstall failure is silent. Fetch it manually:

```bash
# Windows (cmd)
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ && node node_modules/electron/install.js

# macOS / Linux
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
```

`node_modules/electron/path.txt` should contain a path afterwards.

**`npm run pack` hangs.**
The packager is re-downloading the full Electron archive. Pass the mirror variable to hit the local cache:

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm run pack
```

**Does it report which sites I visit?**
No. Logs only record state transitions (`from → to`, reason code, latency, probe stage). No URLs, connection targets or traffic content are stored. The only outbound requests are the egress probes, which try `www.google.com/generate_204` then `cp.cloudflare.com/generate_204`.

## Contributing

Issues and pull requests are welcome. Before submitting:

```bash
npm test        # unit tests must be green
npm run check   # full detection chain on your machine
```

When adding or changing a state rule, add the corresponding case to `test/state.test.js` and record the trade-off in `docs/REQUIREMENTS.md`. For platform-specific changes, note which OS you verified on.

See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the full release history.

## License

[MIT](LICENSE)
