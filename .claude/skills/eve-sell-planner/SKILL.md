---
name: eve-sell-planner
description: Plan where to sell EVE Online loot, or review a saved plan's route for gank risk. Use when the user pastes an inventory list to sell, asks about a sell plan or route safety, or names a run id from data/runs.
---

# EVE Sell Planner

The planner script does all fetching and arithmetic. Never compute ISK, jumps or risk yourself: run the CLI and read its output.

## Make a plan

1. Save the pasted list to a file (tab-separated: name, quantity).
2. `node planner/cli.js plan --file <file>` (options: `--start`, `--min-sec`, `--no-return`, `--tax`, `--structures`, `--max-stops`, `--isk-per-jump`, `--exclude "Region A,Region B"`).
3. Report the option table, the recommended option and its warnings. Mention unresolved item names.

For a what-if ("skip Jita", "allow low-sec"), change the flags and rerun.

## Review a plan

1. `node planner/cli.js show <runId> --option <N> --json` (no id = latest).
2. For each system in `risk.hotspots`, and any low-sec system on the route, search for news from the last two weeks: Reddit r/Eve, forums.eveonline.com, zKillboard. Look for gank fleets, gate camps, events.
3. Save anything dated and sourced: `node planner/cli.js intel add --system <name> --level info|caution|avoid --note "<one sentence>" --source <url> --days 14`
4. If you added `caution` or `avoid` intel, rerun the plan so the scores include it.
5. Write `data/runs/<runId>/review.md`: a verdict line (Go / Go with care / Don't), then the reasons with sources, then what to do differently (detour, split the cargo, other ship, time of day).

## Fees

- Sales tax is the same everywhere. Broker fee applies only to sell orders and depends on the station owner.
- `node planner/cli.js fees` shows what is recorded. When the user tells you a standing, save it: `node planner/cli.js fees standing "<corporation or faction>" <value>`. For a fee they read off the in-game sell window: `node planner/cli.js fees station "<station name>" <percent>`.
- `node planner/cli.js fees at "<station name>"` explains the fee at one station.

## Reading the output

- Risk covers only legs flown with cargo.
- "your size of target" means past victims worth at most 3x the user's cargo plus ship.
- Ship EHP and ganker figures in `planner/ships.json` are rough assumptions. Say so when the gank math is close.
- An item marked `list` earns more as a sell order than sold instantly; `hold` means the only offers are lowballs.
- ESI allows 12,000 request tokens per 15 minutes. `node planner/cli.js budget` shows what is left. If a plan reports it paused for the budget, do not rerun it in a loop: wait, or plan fewer items.
