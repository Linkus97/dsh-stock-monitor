# dsh-stock-monitor

English | [中文](README.zh.md)

[![Release](https://img.shields.io/github/v/release/Linkus97/dsh-stock-monitor?label=release)](https://github.com/Linkus97/dsh-stock-monitor/releases)
[![CI](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DSH Host plugin](https://img.shields.io/badge/DSH-Host%20plugin-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)

<p align="center">
  <img src="icon.svg" width="96" alt="A-share stock monitor icon">
</p>

An A-share market monitor for DeepSeek Harness (DSH). It runs inside the DSH Host, prepares scheduled pre-open, intraday and close reports, picks up to three watchlist stocks after the close, and sends reports to QQ through a local SurfCore bridge.

![Feature illustration: an A-share candlestick chart and a QQ notification bubble](docs/preview.svg)

## Features

- **Pre-open** at 09:26 on trading days: index quotes, holdings, watchlist picks, technical signals and next-day probabilities.
- **Intraday** threshold-based alerts, checked about every 10 minutes.
- **Close** at 15:06: close report, daily watchlist picks (main board by default; ChiNext and STAR Market are optional), and **holding P&L** — daily P&L when share quantities are set, plus cumulative P&L when average cost is set.
- **QQ delivery**: reports go to the owner's private chat and configured groups through SurfCore.
- **QQ commands** from the owner's private chat: add watchlist stocks, add or reduce holdings, set share quantities and average costs.
- **Agent tools**: `stock_monitor_status`, `stock_monitor_manage`, `stock_monitor_picks`.

The plugin schedules itself while DSH is running. It does not install or use Windows Task Scheduler.

## Requirements

- DeepSeek Harness `^0.3.0-rc.2` (the running DSH provides Node).
- A running local SurfCore QQ bridge with:
  - a console token file (for sending messages), and
  - `social-v2.json` state (for reading the owner's QQ commands).
- Network access to Eastmoney and Sina quote endpoints.
- The groups that should receive messages must also be in SurfCore's own `allow.groups` whitelist.

## Install

Install the GitHub source with DSH's plugin manager:

```sh
dsh plugin add github:Linkus97/dsh-stock-monitor
```

Once this repository is included in the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) community index, it can also be installed from DSH's plugin market. The listing metadata is prepared in [marketplace/Linkus97__dsh-stock-monitor.yml](marketplace/Linkus97__dsh-stock-monitor.yml).

When the plugin is enabled for the first time, it creates:

```text
~/.dsh/stock-monitor/
  config.json        # created from config.example.json
  data/              # state, daily K-line cache, picks.json
  out/               # reports and AI input files
  logs/              # monitor/QQ logs
```

Edit `~/.dsh/stock-monitor/config.json` before expecting QQ delivery. At minimum set:

- `qq.bridgeUrl`, `qq.consoleTokenFile`, and `qq.groups`
- `commands.surfcoreStateFile`, `commands.ownerQQ`, and `commands.conversationKey`
- `stocks` (or add them with QQ commands or the `stock_monitor_manage` tool). A holding may include `quantity` (shares) and `cost` (average cost per share).

The background check re-reads this file on every run, so config edits take effect without restarting DSH. See [config.example.json](config.example.json) for all fields.

To change the data directory, set `homeDir` in the plugin row config, or set the `STOCK_MONITOR_HOME` environment variable. The plugin-level settings are:

| Setting | Default | Meaning |
| --- | --- | --- |
| `homeDir` | `~/.dsh/stock-monitor` | Where `config.json` and `data/`, `out/`, `logs/` live |
| `enableScheduler` | `true` | Start the built-in monitor and QQ-command timers |
| `tickIntervalSeconds` | `60` | How often the monitor check is launched |
| `commandIntervalSeconds` | `60` | How often the QQ command watcher is launched |

## QQ setup

The monitor sends the owner's private messages to SurfCore's owner notification endpoint and group messages to its group send endpoint. The group whitelist is enforced by SurfCore.

Owner QQ commands (private chat, one command per line):

```text
关注 宁德时代
关注 300750
持仓 贵州茅台 500股
持仓 600519 100股
持仓数量 600519 800
持仓数量 贵州茅台 800股
成本 600519 1500.25
持仓成本 贵州茅台 1500.25
增加持仓 600519 100股 成本价 1500.25
减少持仓 600519 100股
```

`1手` is converted to 100 shares. A holding can be added without a quantity; daily P&L needs `quantity`, and cumulative P&L also needs `cost`.

`增加持仓` adds the given shares and updates the average cost by share-weighted averaging; it requires both a quantity and a cost price. `减少持仓` reduces the quantity and leaves the average cost unchanged; reducing to zero removes the holding from the list. Realized P&L is not tracked.

The plugin records its command cursor in `data/commands-state.json`, so old chat history is not replayed.

## Watchlist board option

`picks.boards` in `config.json` controls which boards the daily picker scans:

```json
"boards": { "main": true, "chinext": false, "star": false }
```

- `main` — Shanghai/Shenzhen main board, **on by default**
- `chinext` — ChiNext (300/301), off by default
- `star` — STAR Market (688/689), off by default

Beijing Stock Exchange, ST/delisting names, limit-up/limit-down stocks and N/C new listings are always excluded. Run `stock_monitor_picks` or the `picks` command after changing the setting to refresh immediately; otherwise the next close uses it.

## Tools

| Tool | Use |
| --- | --- |
| `stock_monitor_status` | Build the current snapshot as text without sending QQ |
| `stock_monitor_manage` | Add a watchlist stock, add/update a holding and its quantity, or set an existing holding's average cost |
| `stock_monitor_picks` | Re-run the daily picker now |

## Stop or remove

- Disable the plugin in DSH's Plugins page, or set `enableScheduler` to `false`, to stop background work.
- Removing the plugin leaves the data directory in place.
- If you previously installed the standalone Windows tasks `DSH-StockMonitor` or `DSH-StockCommands`, remove them before enabling this plugin's scheduler; otherwise both systems can push duplicate messages:

```powershell
Unregister-ScheduledTask -TaskName DSH-StockMonitor -Confirm:$false -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName DSH-StockCommands -Confirm:$false -ErrorAction SilentlyContinue
```

## Runtime and permissions

- While enabled, the plugin launches local Node child processes every 60 seconds (`monitor.mjs tick` and `commands.mjs`). The `stock_monitor_status` and `stock_monitor_picks` tools also launch them on demand.
- It reads and writes `config.json`, `data/`, `out/` and `logs/` under the data directory, reads the configured SurfCore token file and `social-v2.json` state, and calls Eastmoney/Sina over HTTPS plus the local SurfCore bridge. It has no telemetry or other outbound reporting.
- It does not call an LLM itself; the optional AI deep-review task is a separate DSH schedule.

## Optional AI deep review

This plugin schedules the monitor, daily picker and QQ command watcher. It does not create the optional 15:10 AI deep-review session. If you want that, create a DSH schedule that runs `monitor.mjs ai-brief` with `STOCK_MONITOR_HOME` set to this plugin's data directory, then asks the agent to read `out/ai-input.md` and send a review. A standalone AI-review schedule points at the standalone data directory, not this plugin's.

## Data and limitations

- Quotes and daily candles are fetched from Eastmoney and Sina public endpoints. Reports may contain holdings and share quantities; configure QQ recipients carefully.
- The scheduler only runs while DSH is running. If DSH is closed, no reports are sent.
- Daily picks are a momentum/volume screen, not investment advice or a guarantee of returns. The pre-open/next-day probabilities are statistical summaries of recent samples.
- `quantity` and optional `cost` are stored in the local `config.json`. The close report shows today's mark-to-market P&L, and cumulative P&L against the configured average cost. Both exclude fees, and cumulative P&L does not account for realized gains or later trades outside the configured cost basis.
- `减少持仓` to zero removes the stock entry; add it to the watchlist separately if you still want to track it.

## Development

Node.js 22.19+ or 24+ is required. There are no npm dependencies and no build step.

```sh
npm test              # command, P&L and package-metadata tests
npm pack --dry-run    # inspect the shipped file list
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution and release checklist and [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## License

MIT

See [CHANGELOG.md](CHANGELOG.md) for release notes.
