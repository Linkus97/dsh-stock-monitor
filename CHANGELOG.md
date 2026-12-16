# Changelog

## [Unreleased]

### Changed

- Intraday alerts are much quieter. Indices, sectors and holdings now alert once each time their change on the day reaches a new step (1%, 2% and 3% by default) instead of every time they move 0.35%–1.5% from the last push. Fast moves alert only above 1% for indices and 2% for holdings, with a 30-minute cooldown. In a replay of 31 trading days of index data, index alerts fell from 10.4 a day to 2.4 (the old count is a lower bound: the replay checks every 15 minutes and covers 3 of the 6 indices the old rules watched).
- Ordinary alerts wait at least 20 minutes between pushes and stop after 6 a day; holding alerts and important news wait 5 minutes and are not capped.
- Alerts are short by default: what fired, the main indices, breadth and holdings. Set `alerts.style` to `"full"` for the previous long report.
- Intraday alerts go to the owner only by default; set `alerts.toGroups` to `true` to send them to groups as well.
- News alerts only for 降准, 降息 or 暂停交易, or company news that names a holding; routine macro news (CPI, PMI, Federal Reserve and so on) no longer pushes on its own.
- Daily picks no longer raise intraday alerts unless `alerts.includeAutoPicks` is `true`.
- New `alerts` section in `config.json`; the old `thresholds` settings are no longer read. Existing configs without `alerts` use the new defaults.

### Removed

- The 10-minute turnover-spike alert.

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
