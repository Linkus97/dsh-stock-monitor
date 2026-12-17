# Changelog

## [1.3.0] - 2026-12-17

### Changed

- QQ reports and chat now support SnowLuma direct for a specified bot QQ (`qq.transport: "snowluma"`, `qq.botQQ`, `qq.snowlumaDir`). The plugin reads that account's `onebot_<QQ>.json`, validates it with `get_login_info`, and uses its OneBot HTTP API for sending and reading messages; it does not go through SurfCore or its memory card. SurfCore remains available as the legacy transport.
- QQ chat can also run in groups listed in `commands.groups`. The owner and accounts in `commands.groupOperators` are accepted there, each conversation has its own chat cursor, and replies go back to the source conversation. Other group members are ignored.
- Intraday alerts are much quieter. Indices, sectors and holdings now alert once each time their change on the day reaches a new step (1%, 2% and 3% by default) instead of every time they move 0.35%–1.5% from the last push. Fast moves alert only above 1% for indices and 2% for holdings, with a 30-minute cooldown. In a replay of 31 trading days of index data, index alerts fell from 10.4 a day to 2.4 (the old count is a lower bound: the replay checks every 15 minutes and covers 3 of the 6 indices the old rules watched).
- Ordinary alerts wait at least 20 minutes between pushes and stop after 6 a day; holding alerts and important news wait 5 minutes and are not capped.
- Alerts are short by default: what fired, the main indices, breadth and holdings. Set `alerts.style` to `"full"` for the previous long report.
- Intraday alerts go to the owner only by default; set `alerts.toGroups` to `true` to send them to groups as well.
- News alerts only for 降准, 降息 or 暂停交易, or company news that names a holding; routine macro news (CPI, PMI, Federal Reserve and so on) no longer pushes on its own.
- Daily picks no longer raise intraday alerts unless `alerts.includeAutoPicks` is `true`.
- New `alerts` section in `config.json`; the old `thresholds` settings are no longer read. Existing configs without `alerts` use the new defaults.

- Reports no longer print up/down probabilities. A walk-forward check over 24 indices and sectors showed they scored worse than the historical share of up days, and the confident ones were backwards. Each index and stock now gets a factual technical state (moving-average position, RSI, MACD, distance from the 20-day line), and the trading notes follow that state.
- The AI review input no longer contains probabilities and tells the reviewer not to infer them.
- The daily picker scans the whole market (all eligible stocks on the selected boards) instead of the day's top gainers, turnover and amount lists.
- The picker uses 前复权 daily candles from Tencent, with Eastmoney as the fallback, instead of Sina's unadjusted candles, cached under `data/kline/` and extended daily; a stock is downloaded again only after a dividend or split. Downloads stop after 8 failures in a row.
- `picks.maxKlineFetch` now defaults to 100; `picks.candidatePerList` and `picks.listPages` are no longer used.
- The owner's QQ chat, in private and in allowed groups, is now read as everyday conversation instead of fixed commands (see Added). The old command wording, such as `增加持仓 600519 100股 成本价 1500.25`, is still understood.
- `commandIntervalSeconds` now defaults to 20 seconds (minimum 10) so chat replies arrive quickly.

### Added

- QQ chat: ask about a stock by full name, short name or code ("茅台怎么样") and get about five lines: price, technical state, a trading note, the owner's position and the newest announcement or news flash. Watch, unwatch, buy, sell, clear out and set costs in everyday phrasing ("关注一下宁德时代", "宁德不用盯了", "我买了500股茅台，成本1500", "茅台清仓了"). A missing price or quantity is asked for and can be answered with a bare number. Messages that are not about stocks get no reply. The rules run locally; no language model is used.
- Explicit QQ read-only phrasings such as `查持仓`, `持仓列表`, `帮助` and `指令列表` are supported alongside the natural phrasing.
- A local list of all A-share names, refreshed weekly in `data/stock-names.json`.
- `node commands.mjs --say "…"` shows how a message is read without sending anything.
- `stock_monitor_manage` accepts `unwatch`.
- Pick tracking: picks are recorded in `data/picks-history.json`, and reports show how they did five trading days later (next-day open to fifth-day close) against the average eligible stock. New settings `picks.reviewHorizonDays`, `picks.reviewDays` and `picks.maxListPages`.

### Removed

- The 10-minute turnover-spike alert.
- The 15-minute "next hour" probabilities and the 外围信号 section.

## [1.2.1] - 2026-12-16

### Added

- Plugin detail pages for English and Chinese, with a text-free feature illustration.
- Node test coverage for command parsing, position changes and holding P&L.
- GitHub Actions CI, contribution/security guides, issue forms and a pull request template.

### Changed

- Standardized README badges, preview image, development instructions and repository metadata.

## [1.2.0] - 2026-12-16

### Added

- QQ command `增加持仓 <股票代码> <数量>股 成本价 <价格>` with share-weighted average cost.
- QQ command `减少持仓 <股票代码> <数量>股`; reducing to zero removes the holding.
- `加仓` / `增持` and `减仓` / `减持` aliases.

### Changed

- README now documents the market listing metadata, plugin icon, and release information.

## [1.1.0] - 2026-12-16

### Added

- Holding average cost (`cost`) in the local config.
- Close summary section for cumulative holding P&L, plus the same data in the AI review input.
- QQ command `成本` / `持仓成本` / `成本价` for setting an existing holding's average cost.
- `stock_monitor_manage` tool action `cost`.

## [1.0.0] - 2026-12-16

### Added

- Initial DSH Host plugin: scheduled pre-open, intraday and close reports with QQ delivery through SurfCore.
- Daily watchlist picker with selectable main-board, ChiNext and STAR Market ranges.
- Owner QQ commands for watchlist and holding management, with share quantities.
- Tools: `stock_monitor_status`, `stock_monitor_manage`, `stock_monitor_picks`.
- Localized plugin metadata (English and Chinese), icon, and READMEs.
