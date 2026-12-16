# Contributing

Thanks for helping improve `dsh-stock-monitor`.

## Development

- Node.js 22.19+ or 24+.
- The plugin has no npm dependencies and no build step.
- Run the tests from the repository root with `npm test`.
- Run `npm pack --dry-run` to check the shipped file list before a release.
- Do not commit `config.json`, `data/`, `out/`, `logs/`, console tokens, QQ numbers, group IDs or personal portfolio data.

## Pull requests

- Keep each pull request focused on one change.
- Add or update tests when command parsing, position accounting, P&L formatting or intraday alert rules change.
- Update `CHANGELOG.md` for user-visible or package changes.
- If display metadata changes, update `locale/*.json`, `docs/` and the marketplace entry in `marketplace/`.
- For plugin code changes, verify the behavior in a DSH profile when you can. Do not enable two schedulers (for example the plugin scheduler and the legacy Windows tasks) at the same time.
- Redact secrets, account identifiers and holdings from logs and screenshots.

## Releases

1. Bump the version in `package.json`.
2. Add a matching `CHANGELOG.md` entry.
3. Update the tarball URL in `marketplace/Linkus97__dsh-stock-monitor.yml`.
4. Run `npm test` and `npm pack --dry-run`.
5. Create a GitHub release for the version and attach the packed `.tgz`.

The public community listing lives in the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) repository. The copy under `marketplace/` is this repository's proposed entry in that format.
