# dsh-stock-monitor

English | [中文](README.zh.md)

[![Release](https://img.shields.io/github/v/release/Linkus97/dsh-stock-monitor?label=release)](https://github.com/Linkus97/dsh-stock-monitor/releases)
[![CI](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DSH Host plugin](https://img.shields.io/badge/DSH-Host%20plugin-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)

<p align="center">
  <img src="icon.svg" width="96" alt="A-share stock monitor icon">
</p>

An A-share market monitor for DeepSeek Harness (DSH). It runs inside the DSH Host, prepares scheduled pre-open, intraday and close reports, picks up to three watchlist stocks after the close, and sends reports and chat through a QQ account specified in config (direct SnowLuma OneBot, or the legacy SurfCore bridge).

![Feature illustration: an A-share candlestick chart and a QQ notification bubble](docs/preview.svg)

## Features

- **Pre-open** at 09:26 on trading days: index quotes, holdings, watchlist picks and each index's technical state (moving averages, RSI, MACD). No up/down probabilities; see [Why there are no probabilities](#why-there-are-no-probabilities).
- **Intraday alerts**, checked about every 10 minutes: an index, sector or holding alerts once each time its change on the day reaches a new step, plus fast moves, one-sided market breadth and company news about holdings. Alerts are short, spaced out, capped per day and go to the owner only by default. See [Intraday alert rules](#intraday-alert-rules).
- **Close** at 15:06: close report, daily watchlist picks (main board by default; ChiNext and STAR Market are optional), and **holding P&L** — daily P&L when share quantities are set, plus cumulative P&L when average cost is set.
- **QQ delivery**: reports go to the owner's private chat and configured groups. By default the plugin calls SnowLuma's OneBot HTTP API for the specified bot QQ; the legacy SurfCore bridge is also supported.
- **QQ chat**: the owner and authorized group members can ask about stocks in everyday phrasing, watch or unwatch stocks, list holdings, and record buys, sells and costs. See [QQ chat](#qq-chat).
- **Agent tools**: `stock_monitor_status`, `stock_monitor_manage`, `stock_monitor_picks`.

The plugin schedules itself while DSH is running. It does not install or use Windows Task Scheduler.

## Requirements

- DeepSeek Harness `^0.3.0-rc.2` (the running DSH provides Node).
- One of the following QQ transports:
  - **SnowLuma direct (recommended)**: a local SnowLuma runtime with a dedicated bot QQ logged in and its OneBot HTTP API enabled. The plugin uses the account named by `qq.botQQ`.
  - **SurfCore bridge (legacy)**: a local SurfCore QQ bridge with a console token file and `social-v2.json` state.
- Network access to Eastmoney, Sina and Tencent quote endpoints.
- With SnowLuma direct the owner must add the bot as a friend, and the bot must already be in any group it should use. With SurfCore the target groups must also be in SurfCore's `allow.groups` whitelist.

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

- SnowLuma direct: `qq.transport: "snowluma"`, `qq.botQQ`, `qq.snowlumaDir`, `qq.groups`, `commands.ownerQQ`, `commands.groups` and `commands.groupOperators`
- SurfCore legacy: set `qq.transport` to `"surfcore"` and fill `qq.bridgeUrl`, `qq.consoleTokenFile`, `qq.notifyPath`, `qq.groupSendPath`, `commands.surfcoreStateFile`, `commands.ownerQQ` and `commands.conversationKey`
- `stocks` (or add them later by QQ chat or the `stock_monitor_manage` tool). A holding may include `quantity` (shares) and `cost` (average cost per share).

The background check re-reads this file on every run, so config edits take effect without restarting DSH. See [config.example.json](config.example.json) for all fields.

To change the data directory, set `homeDir` in the plugin row config, or set the `STOCK_MONITOR_HOME` environment variable. The plugin-level settings are:

| Setting | Default | Meaning |
| --- | --- | --- |
| `homeDir` | `~/.dsh/stock-monitor` | Where `config.json` and `data/`, `out/`, `logs/` live |
| `enableScheduler` | `true` | Start the built-in monitor and QQ-command timers |
| `tickIntervalSeconds` | `60` | How often the monitor check is launched |
| `commandIntervalSeconds` | `20` | How often new QQ messages in the private chat and allowed groups are checked (at least 10 s) |

## QQ setup

### SnowLuma direct (recommended)

```json
"qq": {
  "transport": "snowluma",
  "botQQ": "1000000001",
  "snowlumaDir": "C:\\Users\\YOUR_USER\\SnowLuma",
  "historyCount": 100,
  "groups": [],
  "maxChars": 3800
},
"commands": {
  "ownerQQ": "2000000001",
  "groups": [],
  "groupOperators": []
}
```

- The plugin looks up `<snowlumaDir>/config/onebot_<botQQ>.json`, reads that account's OneBot HTTP port and access token, and validates the logged-in account through `get_login_info`. No SurfCore console token or `social-v2.json` file is needed.
- Each QQ account in SnowLuma needs its own non-conflicting OneBot ports. The plugin only needs that account's HTTP server, not WebSocket. Set `qq.snowlumaDir` to the SnowLuma root directory (the one containing `config/onebot_<QQ>.json`).
- To bypass SnowLuma config discovery, set `qq.httpUrl` and provide the HTTP token through `qq.accessTokenFile` or `qq.accessToken`; `qq.botQQ` is still used for account validation.
- `qq.groups` is the report push list; `commands.groups` is the list of groups where chat, holdings queries and commands are handled. In groups only `commands.ownerQQ` is accepted by default; add other trusted QQ numbers to `commands.groupOperators` to let them chat and issue commands. Replies go back to the source conversation. Members outside that list are ignored.
- To keep stock traffic separate from another QQ bot, give the stock monitor its own QQ account and do not put both bots in the same group. The separate account does not need SurfCore and does not enter a SurfCore memory card.
- The owner must add the bot as a friend first; it must already be in any group it should use. Group operators can also change holdings and cost, so allow only trusted accounts.

### SurfCore bridge (legacy)

The monitor sends the owner's private messages to SurfCore's owner notification endpoint and group messages to its group send endpoint. The group whitelist is enforced by SurfCore.

```json
"qq": {
  "transport": "surfcore",
  "bridgeUrl": "http://127.0.0.1:3100",
  "consoleTokenFile": "C:\\Users\\YOUR_USER\\surfcore\\state\\console-token",
  "notifyPath": "/api/notify/owner",
  "groupSendPath": "/api/test-send",
  "groups": []
},
"commands": {
  "surfcoreStateFile": "C:\\Users\\YOUR_USER\\surfcore\\state\\social-v2.json",
  "conversationKey": "private:2000000001",
  "ownerQQ": "2000000001"
}
```

`qq.transport` defaults to `surfcore` when omitted. `config.example.json` shows the SnowLuma direct setup.

QQ chat is described in [QQ chat](#qq-chat) below.

## QQ chat

The owner can talk to the bot in the private QQ chat, and authorized members in groups listed in `commands.groups` can do the same. There is no command syntax to learn. The plugin reads messages with rules (no language model) and answers in a few lines.

**Ask about a stock** by full name, short name or 6-digit code: "茅台怎么样", "宁德时代最近咋样？", "600519", "茅台能买吗". The reply is about four or five lines:

```text
贵州茅台(600519) 1514.0 -0.72% 量比0.81 换手0.2%
技术：均线多头，RSI 59，MACD绿柱，距20日线+1.3%
建议：偏强，可关注｜回踩 1494.6 不破再考虑关注；跌破 1494.6 放弃，放量站稳 1529.3 再看高
持仓：300股，成本1500.0，浮盈+4,206.00元（+0.93%）
公告：12-12 2026年中期权益分派实施公告
```

The 持仓 line appears only for holdings. The last line is the newest announcement from the past 7 days, or else a news flash that names the stock. 建议 uses the same technical rules as the reports and is for reference only.

**Watch / unwatch**: "关注一下宁德时代", "帮我盯着比亚迪", "关注茅台和五粮液"; "宁德不用盯了", "取消关注比亚迪". Holdings are never unwatched; say "清仓了" when you sell out.

**Holdings**:

| Message | Result |
| --- | --- |
| 我买了500股茅台，成本1500 / 茅台又买了2手 1490 | Adds shares and updates the share-weighted average cost |
| 我买了500股茅台 | Asks for the price; answer "1500" (valid for 10 minutes; "算了" cancels) |
| 茅台卖了200股 | Reduces the quantity; average cost unchanged |
| 茅台清仓了 | Removes the holding |
| 茅台成本改成1480 / 茅台现在300股 | Sets the cost / quantity directly |
| 我的持仓 / 查持仓 / 持仓列表 / 关注列表 / 股票帮助 | Lists holdings with P&L / watchlist and today's picks / usage |

Quantities need 股 or 手 (1手 = 100 shares); Chinese numerals such as 五百股 work too. When a short name matches several stocks (such as 平安), the bot asks which one; the owner's own stocks win. Chat that is not about stocks gets no reply.

Notes:

- The stock name list is refreshed from Sina weekly and kept in `data/stock-names.json`.
- Chat cursors and open questions are stored per conversation: `data/commands-state.json` in SurfCore mode, or `data/commands-state-snowluma-<botQQ>.json` in SnowLuma mode, with group cursors in `commands-state-snowluma-<botQQ>.group-<groupID>.json`. Set `commands.stateFile` to override the base filename. Each conversation records its current history on first run and does not replay old chat.
- To see how a phrase is read, run `node commands.mjs --say "茅台怎么样"` locally; it does not send QQ messages or change the config.
- In SurfCore compatibility mode, if SurfCore itself also answers the owner's private chat, a message may get two replies.
- Realized P&L is not tracked.

## Watchlist board option

`picks.boards` in `config.json` controls which boards the daily picker scans:

```json
"boards": { "main": true, "chinext": false, "star": false }
```

- `main` — Shanghai/Shenzhen main board, **on by default**
- `chinext` — ChiNext (300/301), off by default
- `star` — STAR Market (688/689), off by default

Beijing Stock Exchange, ST/delisting names, limit-up/limit-down stocks and N/C new listings are always excluded. Run `stock_monitor_picks` or the `picks` command after changing the setting to refresh immediately; otherwise the next close uses it.

## How picks are made and tracked

After the close, the plugin reads the whole market from Sina's quote list, keeps the stocks on the selected boards whose turnover, market cap and turnover rate qualify and that did not hit a daily limit (usually over a thousand main-board stocks), scores them on price, volume and trend, and takes the top 3.

- **Daily candles** are 前复权 (forward-adjusted) candles from Tencent, with Eastmoney as the fallback, cached under `data/kline/`. Each day only today's candle is appended; a stock is downloaded again only when its previous close no longer matches, which happens after dividends and splits. At first the plugin downloads at most `maxKlineFetch` (100 by default) stocks a day, so it covers the whole list after about 10 trading days and then needs only a few dozen requests a day. Until then it picks among the stocks it already has.
- **Throttling**: these free endpoints throttle by IP. After 8 failed downloads in a row the plugin stops for the day and continues the next day.
- **Tracking**: each day's picks are recorded in `data/picks-history.json`. Five trading days after a pick, its return from the next day's open to the fifth day's close is compared with the average of all eligible stocks over the same window. Reports show one line such as "精选回顾（近20期共60只，次日开盘买入持有5天）：平均 +0.8%，同期全市场 +0.3%，跑赢 31/60".
- **Honest expectations**: in a backtest on about 400 main-board stocks over the past year, the score's top 3 beat a random stock by 0.6 percentage points over 5 days on average, but on only 44% of trading days, and the score quintiles returned almost the same. Treat it as a technical screen, not a stock-picking model, and judge it by the tracked numbers.

Settings under `picks`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `count` | `3` | Picks per day |
| `maxKlineFetch` | `100` | Maximum stocks whose candles are downloaded per day |
| `maxListPages` | `80` | Maximum pages of the quote list (80 stocks a page, by turnover, stopping below `minAmount`) |
| `reviewHorizonDays` | `5` | Holding days used for tracking |
| `reviewDays` | `20` | How many recent pick days the tracking line covers |

## Why there are no probabilities

Earlier versions printed numbers such as "次日上涨概率 58%": among the same stock's last ~260 days, the share of days with a similar score that were followed by a rise. A walk-forward check over 24 indices and sectors (2,760 predictions, each using only earlier data) showed:

- it scored worse than simply quoting the historical share of up days (Brier score 0.259 against 0.249; lower is better);
- days labelled "≥58% up" rose 49.7% of the time the next day and 36.5% of the time over 5 days;
- days labelled "<42%" actually rose 56% of the time the next day.

Numbers like that give false confidence, so reports now only describe the technical state: where the close sits against MA5/20/60 (均线多头, 均线空头, above or below the 20-day line), RSI, the MACD histogram's sign and the distance from the 20-day line. Trading notes for holdings and watchlist stocks follow the moving-average state and support/resistance levels only.

## Intraday alert rules

An intraday alert is sent only in the cases below, and each one is short: what fired, the three main indices, market breadth, holdings and today's P&L.

| Case | Default rule | Priority |
| --- | --- | --- |
| Indices (Shanghai, Shenzhen and ChiNext by default) | Once each time the change on the day reaches a new 1% step; also a move of more than 1% within about 10 minutes | Normal |
| Watched sectors | Once each time the change on the day reaches a new 2% step | Normal |
| Holdings | Once each time the change on the day reaches a new 3% step; also a move of more than 2% within about 10 minutes | High |
| Manually watched stocks | Once each time the change on the day reaches a new 5% step | Normal |
| Daily picks | No alerts by default | — |
| Market breadth | Once a day each when the share of rising stocks falls to 20% or below, or rises to 80% or above | Normal |
| News | Only news containing 降准, 降息 or 暂停交易, or company news (suspension, share sales, restructuring and so on) that names a holding | High |

Each step alerts once a day, so a price hovering around a step does not repeat the alert. For example, Shanghai reaching +1.2% alerts once; falling back to +0.8% and rising to +1.3% stays quiet, and +2% alerts again. Auction moves and news already shown in the pre-open report do not alert again. If the plugin starts during the session, the first check only records the market and sends nothing.

Pacing:

- Normal alerts wait at least 20 minutes after the previous push, with at most 6 a day. A step alert that is held back is not lost; it is sent on a later check if the move still holds.
- High-priority alerts (holdings and important news) wait at least 5 minutes after the previous push and do not count against the daily limit.
- Intraday alerts go to the owner's private chat only by default; pre-open and close reports still go to groups.

Tune the rules under `alerts` in `config.json` (set a step or fast-move threshold to `0` to turn that rule off):

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` turns off all intraday alerts; pre-open and close reports are unaffected |
| `indices` | `["sh","sz","cyb"]` | Indices that can alert |
| `indexStepPct` / `sectorStepPct` / `holdingStepPct` / `watchStepPct` | `1` / `2` / `3` / `5` | Step size (%) for indices, sectors, holdings and manually watched stocks |
| `includeAutoPicks` | `false` | Whether daily picks alert with the watched-stock step |
| `indexRapidPct` / `holdingRapidPct` | `1` / `2` | Move (%) between two checks that counts as a fast move |
| `rapidCooldownMinutes` | `30` | Minimum time between two fast-move alerts for the same item |
| `breadthLowPct` / `breadthHighPct` | `20` / `80` | Share of rising stocks (%) that counts as a one-sided market |
| `holdingNews` | `true` | Alert on company news that names a holding |
| `urgentNewsKeywords` | `["降准","降息","暂停交易"]` | Keywords that make a news item alert on its own |
| `newsWindowMinutes` | `45` | Only news published within this window alerts |
| `minGapMinutes` / `urgentGapMinutes` | `20` / `5` | Minimum time after the previous push for normal and high-priority alerts |
| `maxPushesPerDay` | `6` | Daily limit for normal alerts; `0` means no limit |
| `toGroups` | `false` | Also send intraday alerts to the groups in `qq.groups` |
| `style` | `"compact"` | `"full"` restores the long report with technical state, key levels and trading notes |

When upgrading, an existing `config.json` without `alerts` uses the defaults above. The old `thresholds` settings are no longer used and can be removed.

## Tools

| Tool | Use |
| --- | --- |
| `stock_monitor_status` | Build the current snapshot as text without sending QQ |
| `stock_monitor_manage` | Add or remove a watchlist stock, add/update a holding and its quantity, or set an existing holding's average cost |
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

- While enabled, the plugin launches local Node child processes: `monitor.mjs tick` every 60 seconds and `commands.mjs` every 20 seconds. The `stock_monitor_status` and `stock_monitor_picks` tools also launch them on demand.
- It reads and writes `config.json`, `data/`, `out/` and `logs/` under the data directory, and calls Eastmoney/Sina/Tencent over HTTPS. In SnowLuma mode it reads `<SnowLuma>/config/onebot_<botQQ>.json`, calls the local SnowLuma OneBot HTTP API, and queries the private and allowed-group histories; in SurfCore mode it reads the configured console token and `social-v2.json` state. It has no telemetry or other outbound reporting.
- It does not call an LLM itself; the optional AI deep-review task is a separate DSH schedule.

## Optional AI deep review

This plugin schedules the monitor, daily picker and QQ chat watcher. It does not create the optional 15:10 AI deep-review session. If you want that, create a DSH schedule that runs `monitor.mjs ai-brief` with `STOCK_MONITOR_HOME` set to this plugin's data directory, then asks the agent to read `out/ai-input.md` and send a review. A standalone AI-review schedule points at the standalone data directory, not this plugin's.

## Data and limitations

- Quotes come from Eastmoney and Sina public endpoints, and the picker's daily candles from Tencent and Eastmoney. Reports may contain holdings and share quantities; configure QQ recipients carefully.
- The scheduler only runs while DSH is running. If DSH is closed, no reports are sent.
- Daily picks are a momentum/volume screen, not investment advice or a guarantee of returns; the tracking line in the reports shows how they actually did. Reports do not give up/down probabilities.
- `quantity` and optional `cost` are stored in the local `config.json`. The close report shows today's mark-to-market P&L, and cumulative P&L against the configured average cost. Both exclude fees, and cumulative P&L does not account for realized gains or later trades outside the configured cost basis.
- Selling down to zero, or saying 清仓了, removes the stock entry; say 关注 xx afterwards if you still want to track it.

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
