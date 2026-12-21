# EVE Tool

Electron app with two parts: the Sell Planner (paste loot, get ranked selling plans) and the Exploration Logger (sessions, signatures, sites, containers, hacks and loot, logged through clipboard copies, global hotkeys and an always-on-top overlay). Repo: github.com/AdilDani/eve-tool. Everything, including all data, lives in this folder; `data/` is git-ignored. README.md is the short front page; docs/development.md and docs/exploration-logger.md hold the detail.

## Exploration Logger

- `logger/clipboard.js` classifies copies: probe scanner (6 tab columns, ID like ABC-123), d-scan (name, type, distance, optional type ID first), cargo (name, qty, ...). Probe scanner and d-scan formats confirmed with real copies (`test/fixtures/`, decimal commas). The user cannot copy the overview, and a d-scan may not list cans, so the main flow is: click the can type on the overlay (`store.startContainer`), then the keys.
- `logger/store.js` is all session logic over SQLite (`logger/db.js`, built-in `node:sqlite`, no native modules). Loot = cargo above the session's high-water mark per item. Lost counts the failed try itself.
- `logger/chatlog.js` reads Local_*.txt (UTF-16, BOM per line) for "Channel changed to Local : <system>".
- `app/explorer.js` wires clipboard polling (300 ms), chat log, `globalShortcut` hotkeys and the overlay (`focusable: false`, always on top). `logger/sso.js` is the optional EVE login (PKCE, client ID in git-ignored config.json).
- Hard rule: never send input or automation to the EVE client.
- The overlay works in-game (user, 2026-11-12). It was redesigned after feedback: smaller, resizable from a corner grip (transparent windows cannot be resized from edges on Windows), only four keys shown, no explanatory text. Keep it that way.

## Run it

    npm start                 the desktop app (Electron)
                              also: "EVE Tool" shortcut on the Desktop (electron.exe with this folder)
    npm test                  109 tests, no network
    npm run dev               the same page in a browser at http://127.0.0.1:5199
    node planner/cli.js plan --file data/example.txt

## Layout

- `planner/` — Sell Planner logic, no dependencies. `logger/` — exploration logic. `app/` — windows (`renderer/` main window tabs, `overlay/` in-game overlay).
  - `static.js` one-time map/item download (CCP static data, rebuilt only on a new build)
  - `http.js` cached HTTP, retries, ESI error budget; `budget.js` ESI token budget per route group
  - `market.js` orders, history, average prices
  - `universe.js` map, displayed-security rounding, route search
  - `sell.js` order ranges, price ladders, complete 1-3 stop search (every station alone, in every pair and triple, pruned by an upper bound), Pareto front, jumps per leg (`legs` in each option)
  - `fees.js` sales tax and broker fee per station from skills and standings; `text.js` name matching
  - `risk.js` zKillboard gank digest per system, last-hour kills, gank math, ship advice, intel notes
  - `plan.js` orchestration, listing-vs-instant advice, recommendation, saves `data/runs/<id>/plan.json`
  - `cli.js` command line; `ships.json` ship presets and gank assumptions
- `app/` — Electron shell. `main.js` (window, IPC, review watcher, `--smoke` self-check), `preload.js` (fixed list of requests), `handlers.js` (shared with the dev server), `claude.js` ("Ask an AI": copies a self-contained request; from source only, can open a terminal running Claude Code), `renderer/` (the page, plain JS: `app.js`, and `map.js` for the star map).
- `tools/dev-server.js` — browser preview of the page; cannot open terminals.
- `tools/crosscheck.js` — compares the search against brute force over every station combination.
- `test/` — `node --test`; `helpers.js` holds a six-system toy map.
- `.claude/skills/eve-sell-planner/SKILL.md` — how Claude makes and reviews plans.
- `data/` — `static/` (map), `cache/` (market, kills, `ratelimit.json`), `runs/<id>/` (input, plan, `review.md`), `intel.json`, `settings.json`, `fees.json` (standings and exact per-station broker fees).

## Commands

    node planner/cli.js plan --file <file> [--start X --min-sec 0.5 --no-return --structures --max-stops 2]
    node planner/cli.js show [runId] [--option N] [--json]
    node planner/cli.js runs
    node planner/cli.js risk Uedama
    node planner/cli.js intel add --system Uedama --level caution --note "..." --source URL
    node planner/cli.js budget
    node planner/cli.js fees                                 tax, broker fee, standings
    node planner/cli.js fees standing "Brutor Tribe" 2.15    (none removes it)
    node planner/cli.js fees station "<station name>" 2.4    an exact fee read off the sell window
    node planner/cli.js fees at "<station name>"             what a sell order costs there, and why
    node tools/crosscheck.js data/example.txt                brute-force check of the search
    node planner/cli.js setup [--force]
    npx electron . --smoke <outPrefix> [loot.txt]     drives the Sell tab, saves screenshots, prints SMOKE {...}
    npx electron . --smoke-explore <outPrefix>        drives the logger and overlay (set ESP_DATA_DIR to a scratch folder)

## Rules

- Claude never does the arithmetic. Change settings and rerun the CLI.
- Selling is to buy orders in NPC stations by default (sales tax only). Player structures are opt-in.
- Risk counts only the legs flown with cargo; the trip home is empty.
- Sales tax is the same in every station: 7.5% x (1 - 0.11 x Accounting level). Broker fee is paid only when listing a sell order: 3% - 0.3 x Broker Relations level - 0.03 x faction standing - 0.02 x corporation standing (owner of the station), never below 1%. Instant sales never pay it. Player structures: the owner sets it, so the figure is a guess unless an exact fee was recorded.
- The search is complete, not a shortlist. If it is ever changed, `node tools/crosscheck.js` must still report nothing missed (an earlier shortlist version missed short two-stop plans by up to 87%).
- Ship EHP and the ganker's damage/cost in `planner/ships.json` are rough assumptions, not measured values.
- ESI market orders: 12,000 tokens per 15 minutes per IP (2 per answer, 1 if unchanged, 5 per error). `budget.js` keeps a 5% reserve and waits rather than getting refused. zKillboard publishes no number: two requests at a time, one-hour cache per system.
- User is an Alpha clone: relic and data sites in null-sec, some gas. Exploration staging Fovihi, home market Rens. Ship budget about 20M ISK.
- Commits: the user's own identity, no Claude co-author line (global CLAUDE.md).

## Page design rules (the user found the first version too cluttered)

- The answer leads: where to sell, ISK, jumps, risk. One hero, nothing competing with it.
- Details go behind the four tabs and behind expanders. Risk and skipped items are never hidden.
- Show three plans (recommended, most ISK, stay local); the rest are one click away.
- Space separates groups, not boxes. Colour only for security, risk and the one action button.
- Do not add always-visible controls or panels; fold new options into Settings or a tab.
- The star map lives in the Route tab and is drawn like the in-game map: gates as faint lines, region names, every route system labelled with name and security. Two views: Route, and Where it sells.

## Packaging

- `npm run build` (on Windows) makes `dist/EVE-Tool-Setup-<version>.exe`. Every push to main that changes code runs `.github/workflows/release.yml`, which tests, builds on windows-latest and publishes a new release `v<major>.<minor>.<run number>` (major.minor from package.json).
- The installed app is the Sell Planner only: `app/features.js` switches the Exploration Logger off when packaged (on from source; `EVE_TOOL_EXPLORER=1` turns it on in a packaged build for testing). Off means no Explorer, overlay, hotkeys, clipboard polling, stats or EVE login in main, and `shell.js` neither shows the Explore, Stats, Settings and ? views nor loads their scripts. To ship the logger, set `explorer: true` there.
- Installed (`app.isPackaged`), data lives in `%APPDATA%\EVE Tool\data` and `config.json` sits inside it (`planner/paths.js`). The code is read-only inside app.asar: never write next to it.
- Installed, "Ask an AI" only copies a request (and Paste reply saves the answer as `review.md`). The app must never start Claude Code or any agent on someone else's computer; the terminal launch is for source checkouts only. Both paths confirm first.

## Not done

- `.claude/settings.json` allows the planner CLI, web search, fetches from zkillboard.com / forums.eveonline.com / www.reddit.com, and edits under `data/runs/`. It was written but never exercised: nobody has yet confirmed that a session opened by "Ask Claude" runs without permission prompts.
- "Ask Claude" was tested up to the terminal opening with the right prompt (stand-in program) and the review file appearing in the app. A real Claude review session has not been run end to end.
- macOS terminal launch is written but untested.
