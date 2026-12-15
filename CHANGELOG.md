# Changelog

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
