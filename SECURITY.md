# Security policy

## Supported versions

Security fixes are provided for the latest published version of `dsh-stock-monitor`.

## Reporting a vulnerability

Please report security issues privately through this repository's GitHub Security Advisories page. Do not open a public issue with exploit details, tokens, QQ account data or holdings.

Useful reports include the DSH version, plugin version, a description of the impact and reproduction steps. Remove console tokens, QQ numbers, group IDs, holdings, local file paths and full `config.json` contents before posting.

## Scope and data access

The plugin runs inside the DSH Host and, while enabled, can:

- launch local Node child processes for the monitor and QQ-command watcher;
- read and write its data directory, including `config.json`, report files and logs;
- in SnowLuma mode, read `<SnowLuma>/config/onebot_<botQQ>.json` (including that account's local OneBot HTTP token) and query the private chat and allowed-group histories; in SurfCore mode, read the configured console token and `social-v2.json` state files;
- make HTTPS requests to Eastmoney, Sina and Tencent market-data endpoints;
- call the configured local SnowLuma OneBot HTTP endpoint or legacy SurfCore bridge to send QQ messages.

It has no telemetry and does not send data to any other service. Report content can include holdings, share quantities and cost basis; configure the QQ recipients carefully.
