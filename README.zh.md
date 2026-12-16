# dsh-stock-monitor

[English](README.md) | 中文

[![Release](https://img.shields.io/github/v/release/Linkus97/dsh-stock-monitor?label=release)](https://github.com/Linkus97/dsh-stock-monitor/releases)
[![CI](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DSH Host plugin](https://img.shields.io/badge/DSH-Host%20plugin-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)

<p align="center">
  <img src="icon.svg" width="96" alt="A股盯盘插件图标">
</p>

DeepSeek Harness（DSH）用的 A 股盯盘插件。它运行在 DSH Host 内，定时生成盘前、盘中、收盘报告，收盘后筛选关注个股，并通过本机 SurfCore 桥接把报告发到 QQ。

![功能示意图：A股K线和 QQ 消息气泡](docs/preview.svg)

## 功能

- **盘前 09:26**（交易日）：指数、持仓、关注个股、技术信号和次日概率。
- **盘中提醒**：约每 10 分钟检查一次。指数、板块、持仓的涨跌幅每到一个新档位提醒一次，另外提醒急涨急跌、普涨普跌和持仓公司消息；消息很短，有最小间隔和每日上限，默认只发主人私聊。详见[盘中提醒规则](#盘中提醒规则)。
- **收盘 15:06**：收盘总结、每日关注个股精选（默认主板，可开启创业板/科创板）；设置了持仓数量后显示**持仓今日盈亏**，设置了平均成本后还显示**持仓累计盈亏**。
- **QQ 推送**：报告发送到主人私聊和配置的群，走 SurfCore。
- **QQ 指令**：主人在私聊里添加关注、增加/减少持仓、设置持仓数量和平均成本。
- **Agent 工具**：`stock_monitor_status`、`stock_monitor_manage`、`stock_monitor_picks`。

插件自己定时，不依赖 Windows 计划任务。只有 DSH 在运行时才会检查。

## 前置条件

- DeepSeek Harness `^0.3.0-rc.2`（由运行的 DSH 提供 Node）。
- 本机正在运行的 SurfCore QQ 桥接，提供：
  - 控制台令牌文件（发消息用）；
  - `social-v2.json` 状态（读取主人 QQ 指令用）。
- 能访问东方财富、新浪的行情接口。
- 接收群必须同时在 SurfCore 的 `allow.groups` 白名单里。

## 安装

用 DSH 插件管理器安装 GitHub 源码：

```sh
dsh plugin add github:Linkus97/dsh-stock-monitor
```

当这个仓库被收录进 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 社区索引后，也可以从 DSH 的插件市场安装。收录元数据已按市场格式放在 [marketplace/Linkus97__dsh-stock-monitor.yml](marketplace/Linkus97__dsh-stock-monitor.yml)。

首次启用时，插件会创建：

```text
~/.dsh/stock-monitor/
  config.json        # 从 config.example.json 复制
  data/              # 状态、日K缓存、picks.json
  out/               # 报告和 AI 输入文件
  logs/              # 监控/QQ 日志
```

要收到 QQ 消息，先编辑 `~/.dsh/stock-monitor/config.json`，至少填写：

- `qq.bridgeUrl`、`qq.consoleTokenFile`、`qq.groups`
- `commands.surfcoreStateFile`、`commands.ownerQQ`、`commands.conversationKey`
- `stocks`（或之后用 QQ 指令 / `stock_monitor_manage` 工具添加）；持仓可以填 `quantity`（股）和 `cost`（每股平均成本）

后台检查每轮都会重新读取配置，改完后一般不用重启 DSH。完整字段见 [config.example.json](config.example.json)。

数据目录可以用插件行的 `homeDir` 配置，或环境变量 `STOCK_MONITOR_HOME` 修改。插件级配置：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `homeDir` | `~/.dsh/stock-monitor` | `config.json` 和 `data/`、`out/`、`logs/` 所在目录 |
| `enableScheduler` | `true` | 是否启动内置的监控和 QQ 指令定时器 |
| `tickIntervalSeconds` | `60` | 多久启动一次监控检查 |
| `commandIntervalSeconds` | `60` | 多久启动一次 QQ 指令监听 |

## QQ 配置

主人私聊走 SurfCore 的主人通知接口，群消息走群发接口；群白名单由 SurfCore 控制。

主人私聊指令（一行一条）：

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

`1手` 会按 100 股换算。持仓可以先不填数量；今日盈亏需要 `quantity`，累计盈亏还需要 `cost`。

`增加持仓` 会加上对应股数，并按新增股数加权更新平均成本，必须同时给数量和成本价。`减少持仓` 只减数量，平均成本不变；减到 0 会把该持仓从列表移除。目前不记录已实现盈亏。

指令游标保存在 `data/commands-state.json`，不会回放旧聊天记录。

## 每日精选的板块选项

`config.json` 里的 `picks.boards` 控制每日选股范围：

```json
"boards": { "main": true, "chinext": false, "star": false }
```

- `main` — 沪深主板，**默认开启**
- `chinext` — 创业板（300/301），默认关闭
- `star` — 科创板（688/689），默认关闭

北交所、ST/退市、涨跌停、N/C 新股始终排除。改完可以调用 `stock_monitor_picks` 或 `picks` 命令立即重选；不操作的话下一次收盘生效。

## 盘中提醒规则

盘中提醒只在下面这些情况发出，每条都很短（触发原因、三大指数、涨跌家数、持仓和今日浮动）：

| 情况 | 默认规则 | 优先级 |
| --- | --- | --- |
| 指数（默认上证、深成、创业板） | 当天涨跌幅每到一个新的 1% 档位提醒一次；约 10 分钟内涨跌超过 1% 也提醒 | 普通 |
| 关注板块 | 当天涨跌幅每到一个新的 2% 档位提醒一次 | 普通 |
| 持仓 | 当天涨跌幅每到一个新的 3% 档位提醒一次；约 10 分钟内涨跌超过 2% 也提醒 | 高 |
| 手动关注的个股 | 当天涨跌幅每到一个新的 5% 档位提醒一次 | 普通 |
| 每日精选个股 | 默认不提醒 | — |
| 涨跌家数 | 上涨家数占比跌到 20% 以下（普跌）或升到 80% 以上（普涨），当天各提醒一次 | 普通 |
| 消息 | 只有含“降准”“降息”“暂停交易”的消息，或者提到持仓名称的公司公告类消息（停牌、减持、重组等） | 高 |

同一个档位当天只提醒一次，价格在档位附近来回波动不会反复推送。比如上证涨到 +1.2% 时提醒一次，回落到 +0.8% 再涨回 +1.3% 不会再提醒，涨到 +2% 才会提醒下一次。盘前报告里已经看到的竞价涨跌和消息不会在盘中再提醒一次；插件在盘中启动时，第一轮只记下当时的行情，不推送。

发送节奏：

- 普通提醒距上一条推送至少 20 分钟，每天最多 6 条；被挡下的档位提醒不会丢，行情还在的话下一轮再发。
- 高优先级提醒（持仓和重要消息）距上一条推送至少 5 分钟，不受每日上限限制。
- 盘中提醒默认只发主人私聊，不发群；盘前和收盘报告照常发群。

规则可以在 `config.json` 的 `alerts` 里调整（档位或急涨急跌填 `0` 表示关闭这一项）：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 设为 `false` 关闭全部盘中提醒，盘前和收盘报告不受影响 |
| `indices` | `["sh","sz","cyb"]` | 参与提醒的指数 |
| `indexStepPct` / `sectorStepPct` / `holdingStepPct` / `watchStepPct` | `1` / `2` / `3` / `5` | 指数、板块、持仓、手动关注个股的档位大小（%） |
| `includeAutoPicks` | `false` | 每日精选个股是否按关注个股的档位提醒 |
| `indexRapidPct` / `holdingRapidPct` | `1` / `2` | 两次检查之间涨跌超过多少（%）算急涨急跌 |
| `rapidCooldownMinutes` | `30` | 同一标的两次急涨急跌提醒的最小间隔 |
| `breadthLowPct` / `breadthHighPct` | `20` / `80` | 普跌、普涨的上涨家数占比界线（%） |
| `holdingNews` | `true` | 是否提醒提到持仓名称的公司公告类消息 |
| `urgentNewsKeywords` | `["降准","降息","暂停交易"]` | 单独触发提醒的消息关键词 |
| `newsWindowMinutes` | `45` | 只提醒这段时间内发布的消息 |
| `minGapMinutes` / `urgentGapMinutes` | `20` / `5` | 普通、高优先级提醒距上一条推送的最小间隔 |
| `maxPushesPerDay` | `6` | 每天最多几条普通提醒，`0` 表示不限 |
| `toGroups` | `false` | 盘中提醒是否也发到 `qq.groups` 里的群 |
| `style` | `"compact"` | 设为 `"full"` 改回带预测、关键位和操作建议的完整报告 |

从旧版本升级时，已有的 `config.json` 里没有 `alerts` 也没关系，插件会使用上面的默认值。旧的 `thresholds` 配置已经不再使用，可以删掉。

## 工具

| 工具 | 用途 |
| --- | --- |
| `stock_monitor_status` | 生成当前快照文本，不发 QQ |
| `stock_monitor_manage` | 添加关注，添加/更新持仓及数量，或给已有持仓设置平均成本 |
| `stock_monitor_picks` | 立即重新运行每日选股 |

## 停止 / 卸载

- 在 DSH 插件页关闭插件，或把 `enableScheduler` 设为 `false`，可停止后台检查。
- 卸载插件不会删除数据目录。
- 如果你之前装过独立版的 Windows 计划任务 `DSH-StockMonitor` 或 `DSH-StockCommands`，启用本插件定时器前请先移除，否则两套系统可能重复推送：

```powershell
Unregister-ScheduledTask -TaskName DSH-StockMonitor -Confirm:$false -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName DSH-StockCommands -Confirm:$false -ErrorAction SilentlyContinue
```

## 运行方式和权限

- 启用期间，插件每 60 秒会启动本地 Node 子进程（`monitor.mjs tick` 和 `commands.mjs`）；`stock_monitor_status` 和 `stock_monitor_picks` 工具也会按需启动它们。
- 它会读写数据目录下的 `config.json`、`data/`、`out/` 和 `logs/`，读取配置的 SurfCore 令牌文件和 `social-v2.json` 状态，通过 HTTPS 请求东方财富/新浪行情，并调用本机 SurfCore 桥接。没有遥测或其他外发上报。
- 插件本身不调用大模型；可选的 AI 深度复盘是另一个独立的 DSH 定时任务。

## 可选的 AI 深度复盘

本插件只定时运行监控、每日选股和 QQ 指令监听，不会创建 15:10 的 AI 深度复盘任务。如果你需要，可以自己建一个 DSH 定时任务：把 `STOCK_MONITOR_HOME` 指向本插件的数据目录运行 `monitor.mjs ai-brief`，再让 agent 读取 `out/ai-input.md` 生成复盘并发送。原来的独立版 AI 复盘任务指向的是独立版数据目录，不是本插件的目录。

## 数据与限制

- 行情和日K来自东方财富、新浪的公开接口。报告可能包含持仓和持仓数量，请谨慎配置 QQ 接收方。
- 只有 DSH 运行时定时器才会工作；DSH 关闭时不会推送。
- 每日精选是基于量价/趋势的筛选，不构成投资建议，也不保证收益；盘前/次日概率只是近期样本的统计摘要。
- 持仓数量和可选成本保存在本地 `config.json`。收盘报告会显示今日浮动盈亏，以及在设置平均成本后的累计盈亏；两者都不含手续费，累计盈亏也不包含已实现收益或之后在配置以外的交易。
- `减少持仓` 减到 0 会移除该股票条目；如果还想继续跟踪，需要另外发“关注”。

## 开发

需要 Node.js 22.19+ 或 24+，没有 npm 依赖，也没有构建步骤。

```sh
npm test              # 指令、盈亏和包元数据测试
npm pack --dry-run    # 查看发布包文件清单
```

贡献和发版流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

MIT

版本记录见 [CHANGELOG.md](CHANGELOG.md)。
