# Developing EVE Tool

## Run from source

Needs Windows, [Node.js](https://nodejs.org) 22 or newer, and git.

```bash
git clone https://github.com/AdilDani/eve-tool.git
cd eve-tool
npm install
npm start
```

The first time you plan a sale, the app downloads CCP's static map and item data once (about 100 MB, shrunk to a few MB on disk).

## A second opinion from an AI

On a plan's **Second opinion** tab, **Ask an AI to check this route** asks first, then copies a request to your clipboard: the route, the cargo and the risk notes. Paste it into any assistant (Claude, ChatGPT, Gemini…), ideally one with web search, so it can look for recent gate camps and gank reports. Copy its answer and press **Paste reply** to keep it with the plan.

The app itself never contacts an AI and never runs anything on your computer for one. Run from source, the same button can instead open [Claude Code](https://claude.com/claude-code) in a terminal with the project's `eve-sell-planner` skill, which writes the review straight into the plan.

## Where data is stored

Everything stays on your computer. Installed, it is in `%APPDATA%\EVE Tool\data`, outside the install, so updating or uninstalling never touches it. Run from source, it is the `data` folder inside the project, which git ignores. Settings > Open the data folder takes you there.

| Path | What |
|---|---|
| `data/exploration.sqlite` | The exploration log (SQLite, written on every action) |
| `data/containers.json` | Which scanned objects count as containers. Edit it freely |
| `data/tool-settings.json` | Hotkeys, overlay, prices, reminders |
| `data/settings.json`, `data/fees.json` | Sell Planner settings, standings and fees |
| `data/runs/<date-time>/` | Each sell plan: `plan.json`, `summary.json`, `report.html` |
| `data/exports/` | CSV and JSON exports from the Stats tab |
| `data/static/`, `data/cache/` | Map data and API caches (safe to delete) |
| `data/sso.json` | EVE login tokens, if you log in |

## Commands

```bash
npm run build                                     # Windows installer in dist/ (run on Windows)
npm test                                          # 109 tests, no network
node planner/cli.js plan --file data/example.txt  # Sell Planner from the command line
npm run dev                                       # Sell tab in a browser at http://127.0.0.1:5199
npx electron . --smoke out data/example.txt       # drives the Sell tab, saves screenshots
npx electron . --smoke-explore out                # drives the logger and overlay; set ESP_DATA_DIR to a scratch folder first
```

Layout: `planner/` is the Sell Planner logic, `logger/` the exploration logic (clipboard classification, database, sessions, chat log, valuation, stats, EVE login), `app/` the Electron windows, `test/` the tests. The Claude Code skill for sell plans is in `.claude/skills/eve-sell-planner/`.

The probe scanner and d-scan parsers are tested against real copies from the game client (`test/fixtures/`), including decimal commas. Container names and site layouts come from EVE University's wiki. If your client copies something differently, paste a sample into an issue and the parser and its tests can be adjusted.

## Releasing

Releases are automatic. Every push to `main` that changes code (anything but
Markdown, `docs/` and issue templates) runs `.github/workflows/release.yml`
on Windows: it runs the tests, builds the installer and publishes it as a new
GitHub release, `v<major>.<minor>.<run number>`. To start a new minor or major
line, change `version` in `package.json`. The workflow can also be started by
hand from the Actions tab.
