# EVE Tool

A desktop app for EVE Online with two parts:

- **Sell Planner.** Paste loot from an inventory window and get ranked selling plans: which stations, net ISK after tax, total jumps, the lowest security on the route, gank risk and a map. Every plan is saved with an HTML report and a JSON summary.
- **Exploration Logger.** Logs every session, system, signature, site, container, hack attempt and loot while you play, through clipboard copies and hotkeys, with a small overlay on top of EVE. Gives ISK per hour, fail rates, ISK lost to blown containers and spawn statistics.

**It never sends input to the EVE client.** It reads your clipboard, reads EVE's own chat log files, calls the public EVE API (ESI), and listens to your hotkeys. One key press from you is one logged action in the app.

## Setup

Needs Windows, [Node.js](https://nodejs.org) 22 or newer, and git.

```bash
git clone https://github.com/AdilDani/eve-tool.git
cd eve-tool
npm install
npm start
```

The first time you plan a sale, the app downloads CCP's static map and item data once (about 100 MB, shrunk to a few MB on disk).

### In EVE

- **Windowed or Fixed Window mode.** The overlay cannot sit on top of full screen.
- **Settings > Chat > Log chat to file: on.** The app reads the current system from the Local chat log. It applies from your next login.

### Optional: EVE login

Lets the app see your system as a backup for the chat log, pause the session while docked, check your assets after a session, and match loot to wallet sales. Read-only. Everything else works without it.

1. At [developers.eveonline.com](https://developers.eveonline.com), create an application.
2. Connection type: Authentication & API Access. Callback URL: `http://localhost:51515/callback`.
3. Scopes: `esi-location.read_location.v1 esi-location.read_ship_type.v1 esi-location.read_online.v1 esi-assets.read_assets.v1 esi-wallet.read_character_wallet.v1`.
4. In the app, Settings > EVE login: paste the Client ID (saved in `config.json`, which git ignores; see `config.example.json`) and press Log in with EVE. No secret key is used.

## Keys

The four you use, changeable in Settings:

| Keys | Action |
|---|---|
| Ctrl+Shift+1 | Cleared: the can is opened and looted |
| Ctrl+Shift+2 | Failed: a hack try failed, the can is still there |
| Ctrl+Shift+3 | Lost: the hack failed and the can blew up (counts that failed try, so press only this) |
| Ctrl+Shift+5 | Site done |

Rarely needed: Ctrl+Shift+6 pauses the timer, Ctrl+Shift+4 skips a can; both are also on the overlay. F1 to F8 are avoided because they activate modules in EVE; Tab and plain letters are refused.

## How a site goes

1. **Probe scanner:** Ctrl+A, Ctrl+C. Signatures are saved. A relic or data site scanned to 100% is named on the overlay, which then offers its can types.
2. **Cargo:** Ctrl+A, Ctrl+C once, as the starting point for loot.
3. **At a can, click its type on the overlay** (Debris, Rubble, Remains, Ruins, or the four data cans).
4. **Hack it, then press** Cleared, Failed or Lost.
5. **Copy the cargo again** after looting. The new items become the loot of that can, valued at the best Rens or Jita buy order.
6. **Site done** when finished. Jumping to another system also closes the site.

Optional: if your directional scanner lists the cans while you are in the site, copying it fills in the list of cans, closest first. Move the overlay by its top bar; resize it from its bottom-right corner.

The ? tab in the app has the same cheat sheet, and a short tour can be replayed from Settings.

## Where data is stored

Everything stays on your computer, in the `data` folder inside the app folder. Git ignores all of it.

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

## For developers

```bash
npm test                                          # 109 tests, no network
node planner/cli.js plan --file data/example.txt  # Sell Planner from the command line
npm run dev                                       # Sell tab in a browser at http://127.0.0.1:5199
npx electron . --smoke out data/example.txt       # drives the Sell tab, saves screenshots
npx electron . --smoke-explore out                # drives the logger and overlay; set ESP_DATA_DIR to a scratch folder first
```

Layout: `planner/` is the Sell Planner logic, `logger/` the exploration logic (clipboard classification, database, sessions, chat log, valuation, stats, EVE login), `app/` the Electron windows, `test/` the tests. The Claude Code skill for sell plans is in `.claude/skills/eve-sell-planner/`.

The probe scanner and d-scan parsers are tested against real copies from the game client (`test/fixtures/`), including decimal commas. Container names and site layouts come from EVE University's wiki. If your client copies something differently, paste a sample into an issue and the parser and its tests can be adjusted.
