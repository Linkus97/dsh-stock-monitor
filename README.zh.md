# dsh-stock-monitor

[English](README.md) | 中文

[![Release](https://img.shields.io/github/v/release/Linkus97/dsh-stock-monitor?label=release)](https://github.com/Linkus97/dsh-stock-monitor/releases)
[![CI](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/Linkus97/dsh-stock-monitor/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DSH Host plugin](https://img.shields.io/badge/DSH-Host%20plugin-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)

<p align="center">
  <img src="icon.svg" width="96" alt="A股盯盘插件图标">
</p>

DeepSeek Harness（DSH）用的 A 股盯盘插件。它运行在 DSH Host 内，定时生成盘前、盘中、收盘报告，收盘后筛选关注个股，并通过配置里指定的 QQ 号（SnowLuma 直连；兼容旧的 SurfCore 桥接）发送报告和聊天。

![功能示意图：A股K线和 QQ 消息气泡](docs/preview.svg)

## 功能

- **盘前 09:26**（交易日）：指数、持仓、关注个股，以及各指数的技术状态（均线位置、RSI、MACD）。不给涨跌概率，原因见[为什么不给涨跌概率](#为什么不给涨跌概率)。
- **盘中提醒**：约每 10 分钟检查一次。指数、板块、持仓的涨跌幅每到一个新档位提醒一次，另外提醒急涨急跌、普涨普跌和持仓公司消息；消息很短，有最小间隔和每日上限，默认只发主人私聊。详见[盘中提醒规则](#盘中提醒规则)。
- **收盘 15:06**：收盘总结、每日关注个股精选（默认主板，可开启创业板/科创板）；设置了持仓数量后显示**持仓今日盈亏**，设置了平均成本后还显示**持仓累计盈亏**。
- **QQ 推送**：报告发送到主人私聊和配置的群；默认通过 SnowLuma 直连指定机器人 QQ，也可使用旧版 SurfCore 桥接。
- **QQ 聊天**：主人和授权群成员用平常的话问个股（几行行情、技术状态和建议）、关注或取消关注、记录买卖和成本，也能查持仓和帮助。详见 [QQ 聊天](#qq-聊天)。
- **Agent 工具**：`stock_monitor_status`、`stock_monitor_manage`、`stock_monitor_picks`。

插件自己定时，不依赖 Windows 计划任务。只有 DSH 在运行时才会检查。

## 前置条件

- DeepSeek Harness `^0.3.0-rc.2`（由运行的 DSH 提供 Node）。
- QQ 传输二选一：
  - **SnowLuma 直连（推荐）**：本机 SnowLuma 登录了一个专用机器人 QQ，并开启该账号的 OneBot HTTP 服务；插件通过 `qq.botQQ` 指定账号，使用它的 HTTP 端口和令牌。
  - **SurfCore 桥接（兼容旧配置）**：本机运行 SurfCore QQ 桥接，提供控制台令牌文件和 `social-v2.json` 状态。
- 能访问东方财富、新浪、腾讯的行情接口。
- 使用 SnowLuma 直连时，主人要先加机器人为好友；群聊需要机器人已在群里。使用 SurfCore 时，接收群必须同时在 SurfCore 的 `allow.groups` 白名单里。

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

- SnowLuma 直连：`qq.transport: "snowluma"`、`qq.botQQ`、`qq.snowlumaDir`、`qq.groups`，以及 `commands.ownerQQ`、`commands.groups`、`commands.groupOperators`
- SurfCore 兼容：把 `qq.transport` 设为 `"surfcore"`，填 `qq.bridgeUrl`、`qq.consoleTokenFile`、`qq.notifyPath`、`qq.groupSendPath`，以及 `commands.surfcoreStateFile`、`commands.ownerQQ`、`commands.conversationKey`
- `stocks`（或之后在 QQ 里聊天 / 用 `stock_monitor_manage` 工具添加）；持仓可以填 `quantity`（股）和 `cost`（每股平均成本）

后台检查每轮都会重新读取配置，改完后一般不用重启 DSH。完整字段见 [config.example.json](config.example.json)。

数据目录可以用插件行的 `homeDir` 配置，或环境变量 `STOCK_MONITOR_HOME` 修改。插件级配置：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `homeDir` | `~/.dsh/stock-monitor` | `config.json` 和 `data/`、`out/`、`logs/` 所在目录 |
| `enableScheduler` | `true` | 是否启动内置的监控和 QQ 聊天定时器 |
| `tickIntervalSeconds` | `60` | 多久启动一次监控检查 |
| `commandIntervalSeconds` | `20` | 多久检查一次 QQ 私聊和允许群里的新消息（最少 10 秒） |

## QQ 配置

### SnowLuma 直连（推荐）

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

- 插件按 `qq.botQQ` 找到 `<snowlumaDir>/config/onebot_<botQQ>.json`，读取该账号的 OneBot HTTP 端口和访问令牌，并通过 `get_login_info` 校验实际登录账号。它不需要 SurfCore 控制台令牌或 `social-v2.json`。
- SnowLuma 中每个 QQ 账号的 OneBot 端口必须互不冲突。插件只需要 HTTP 服务，不需要 WebSocket；`qq.snowlumaDir` 指向 SnowLuma 根目录（包含 `config/onebot_<QQ号>.json` 的那一层）。
- 如果不想让插件扫描 SnowLuma 配置，也可以设置 `qq.httpUrl`，并用 `qq.accessTokenFile` 或 `qq.accessToken` 提供访问令牌；`qq.botQQ` 仍用于账号校验。
- `qq.groups` 是报告要抄送的群；`commands.groups` 是允许聊天、查持仓和下指令的群。群里默认只接受 `commands.ownerQQ`，要让其他群成员也能使用，把他们的 QQ 加进 `commands.groupOperators`；不在授权列表里的成员会被忽略。机器人会回到来源会话发回执。
- 想让股票监控和另一个 QQ 机器人完全隔离，就给股票监控单独一个 QQ 号，不和另一个角色同群。独立 QQ 不需要接入 SurfCore，也不会进入 SurfCore 的记忆卡。
- 主人必须先加机器人为 QQ 好友；群聊需要机器人已经在群里。`commands.groupOperators` 里的成员也能修改持仓和成本，只应加入信任的人。

### SurfCore 桥接（兼容旧配置）

主人私聊走 SurfCore 的主人通知接口，群消息走群发接口；群白名单由 SurfCore 控制。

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

`qq.transport` 缺省是 `surfcore`。`config.example.json` 默认展示 SnowLuma 直连配置。

聊天用法见下面的 [QQ 聊天](#qq-聊天)。

## QQ 聊天

主人在 QQ 私聊里、以及 `commands.groups` 里被授权的群成员，都可以直接用平常的话说，不用记固定格式。插件按规则理解（不调用大模型），每条回复只有几行。

**问个股**：说股票全称、简称或 6 位代码，例如“茅台怎么样”“宁德时代最近咋样？”“600519”“茅台能买吗”。回复大约 4～5 行：

```text
贵州茅台(600519) 1514.0 -0.72% 量比0.81 换手0.2%
技术：均线多头，RSI 59，MACD绿柱，距20日线+1.3%
建议：偏强，可关注｜回踩 1494.6 不破再考虑关注；跌破 1494.6 放弃，放量站稳 1529.3 再看高
持仓：300股，成本1500.0，浮盈+4,206.00元（+0.93%）
公告：12-12 2026年中期权益分派实施公告
```

持仓那一行只在这只股票是持仓时出现；最后一行是最近 7 天的公告，没有公告时换成当天提到它的快讯。“建议”和报告里的操作建议是同一套技术面规则，只供参考。

**关注 / 取消关注**：“关注一下宁德时代”“帮我盯着比亚迪”“关注茅台和五粮液”；“宁德不用盯了”“取消关注比亚迪”。持仓不会被取消关注，清仓时说“清仓了”就行。

**持仓**：

| 说法 | 结果 |
| --- | --- |
| 我买了500股茅台，成本1500 / 茅台又买了2手 1490 | 增加持仓，按股数加权更新平均成本 |
| 我买了500股茅台 | 追问买入价，直接回“1500”就行（10 分钟内有效，说“算了”取消） |
| 茅台卖了200股 | 减少持仓，平均成本不变 |
| 茅台清仓了 | 移出持仓 |
| 茅台成本改成1480 / 茅台现在300股 | 直接改成本 / 数量 |
| 我的持仓 / 查持仓 / 持仓列表 / 关注列表 / 股票帮助 | 列出持仓和盈亏 / 关注和今日精选 / 用法 |

数量要带“股”或“手”（1手=100股）；“五百股”这样的中文数字也行。简称对应多只股票时（比如“平安”），会先问是哪一只；自己的持仓和关注优先。跟股票无关的聊天不会回复。

几点说明：

- 股票名称表每周从新浪更新一次，存在 `data/stock-names.json`。
- 聊天游标和待回答的问题按会话保存：SurfCore 模式默认是 `data/commands-state.json`，SnowLuma 模式默认是 `data/commands-state-snowluma-<botQQ>.json`，群聊额外用 `commands-state-snowluma-<botQQ>.group-<群号>.json`；也可以用 `commands.stateFile` 覆盖基础文件名。每个会话首次运行都会记录当前历史，不会回放旧聊天记录。
- 本机调试可以用 `node commands.mjs --say "茅台怎么样"` 看一句话会怎么被理解；这个命令不发 QQ，也不改配置。
- 使用 SurfCore 兼容模式时，如果 SurfCore 本身也会回复主人私聊，同一条消息可能收到两条回复。
- 目前不记录已实现盈亏。

## 每日精选的板块选项

`config.json` 里的 `picks.boards` 控制每日选股范围：

```json
"boards": { "main": true, "chinext": false, "star": false }
```

- `main` — 沪深主板，**默认开启**
- `chinext` — 创业板（300/301），默认关闭
- `star` — 科创板（688/689），默认关闭

北交所、ST/退市、涨跌停、N/C 新股始终排除。改完可以调用 `stock_monitor_picks` 或 `picks` 命令立即重选；不操作的话下一次收盘生效。

## 每日精选怎么选、效果怎么看

收盘后，插件从新浪行情列表读取全市场，筛出所选板块里成交额、市值、换手率合格且当天没有涨跌停的股票（主板一般一千多只），再按量价和趋势打分，取前 3 只。

- **日K数据**：用前复权日K（腾讯为主，东方财富备用），存到数据目录的 `data/kline/`。之后每天只把当天的K线接上；遇到分红送转导致昨收对不上时，才重新下载这只股票。首次使用时每天最多下载 `maxKlineFetch`（默认 100）只，大约 10 个交易日后覆盖全部可选股票，之后每天只需要几十次请求。覆盖还不全的那几天，只在已有数据的股票里选。
- **限流保护**：这些免费接口会按 IP 限流。下载连续失败 8 次时，本次停止下载，第二天继续。
- **效果跟踪**：每天的精选记在 `data/picks-history.json`。入选满 5 个交易日后，按“次日开盘买入、第 5 天收盘卖出”计算收益，并和同期全部可选股票的平均收益比较。报告里会显示一行，例如“精选回顾（近20期共60只，次日开盘买入持有5天）：平均 +0.8%，同期全市场 +0.3%，跑赢 31/60”。
- **实话实说**：用约 400 只主板股票、近一年数据做的回测里，这个打分持有 5 天平均比随机股票多 0.6 个百分点，但只有 44% 的交易日跑赢；按分数分成五组，各组收益几乎没有差别。所以它只是一个技术面筛选，不是选股模型，请以“精选回顾”的实际数字为准。

相关配置（`picks` 里）：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `count` | `3` | 每天精选几只 |
| `maxKlineFetch` | `100` | 每天最多新下载几只股票的日K |
| `maxListPages` | `80` | 行情列表最多读几页（每页 80 只，按成交额从高到低，低于 `minAmount` 就停） |
| `reviewHorizonDays` | `5` | 效果跟踪的持有天数 |
| `reviewDays` | `20` | 效果跟踪统计最近几期 |

## 为什么不给涨跌概率

旧版本会给出“次日上涨概率 58%”这样的数字：做法是在同一只股票过去约 260 天里，找信号分相近的日子，数一数其中第二天上涨的比例。我们用 24 个指数和板块、2760 次滚动预测检验过（每次只用当天以前的数据）：

- 它的准确度不如直接用历史上涨比例（Brier 分数 0.259，直接用历史比例是 0.249，越低越好）；
- 标着“≥58% 上涨”的日子，第二天实际只有 49.7% 上涨，5 天后只有 36.5% 上涨；
- 标着“<42%”的日子，第二天实际反而有 56% 上涨。

这样的数字会给人错误的确定感，所以现在的报告只描述技术状态：收盘价相对 MA5/20/60 的位置（均线多头、均线空头、20日线上方/下方震荡）、RSI、MACD 柱方向和距 20 日线的距离。持仓和关注个股的操作建议也只按均线状态和支撑压力位来写。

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
| `style` | `"compact"` | 设为 `"full"` 改回带技术状态、关键位和操作建议的完整报告 |

从旧版本升级时，已有的 `config.json` 里没有 `alerts` 也没关系，插件会使用上面的默认值。旧的 `thresholds` 配置已经不再使用，可以删掉。

## 工具

| 工具 | 用途 |
| --- | --- |
| `stock_monitor_status` | 生成当前快照文本，不发 QQ |
| `stock_monitor_manage` | 添加或取消关注，添加/更新持仓及数量，或给已有持仓设置平均成本 |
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

- 启用期间，插件会启动本地 Node 子进程：`monitor.mjs tick` 每 60 秒一次，`commands.mjs` 每 20 秒一次；`stock_monitor_status` 和 `stock_monitor_picks` 工具也会按需启动它们。
- 它会读写数据目录下的 `config.json`、`data/`、`out/` 和 `logs/`，通过 HTTPS 请求东方财富/新浪/腾讯行情。SnowLuma 直连时读取 `<SnowLuma>/config/onebot_<botQQ>.json`，调用本机 SnowLuma OneBot HTTP，并查询私聊和允许群的历史；SurfCore 兼容模式读取已配置的令牌文件和 `social-v2.json`。没有遥测或其他外发上报。
- 插件本身不调用大模型；可选的 AI 深度复盘是另一个独立的 DSH 定时任务。

## 可选的 AI 深度复盘

本插件只定时运行监控、每日选股和 QQ 聊天监听，不会创建 15:10 的 AI 深度复盘任务。如果你需要，可以自己建一个 DSH 定时任务：把 `STOCK_MONITOR_HOME` 指向本插件的数据目录运行 `monitor.mjs ai-brief`，再让 agent 读取 `out/ai-input.md` 生成复盘并发送。原来的独立版 AI 复盘任务指向的是独立版数据目录，不是本插件的目录。

## 数据与限制

- 行情来自东方财富、新浪的公开接口，选股日K来自腾讯和东方财富。报告可能包含持仓和持仓数量，请谨慎配置 QQ 接收方。
- 只有 DSH 运行时定时器才会工作；DSH 关闭时不会推送。
- 每日精选是基于量价/趋势的筛选，不构成投资建议，也不保证收益；实际效果见报告里的“精选回顾”。报告不提供涨跌概率。
- 持仓数量和可选成本保存在本地 `config.json`。收盘报告会显示今日浮动盈亏，以及在设置平均成本后的累计盈亏；两者都不含手续费，累计盈亏也不包含已实现收益或之后在配置以外的交易。
- 卖到 0 股或说“清仓了”会移除该股票条目；如果还想继续跟踪，再说一句“关注 xx”。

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
