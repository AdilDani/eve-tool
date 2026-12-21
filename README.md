# EVE Tool

Paste the loot from your EVE Online cargo hold and see where to sell it. EVE Tool checks live market orders and ranks the options by ISK after tax, jumps, the lowest security on the route and how often haulers are ganked along it.

![A sell plan: where to sell, ISK after tax, jumps and gank risk](docs/screenshot-plan.png)

## Download

**[EVE Tool for Windows](https://github.com/AdilDani/eve-tool/releases/latest)**: get the `.exe` from the latest release and run it. Windows may warn because the app isn't signed: click **More info → Run anyway**.

## What it does

- Turns a pasted inventory into ranked plans: sell everything in one station, or split the cargo across two or three.
- Uses sales tax and broker fees worked out from your skills and standings.
- Shows the route on a star map, with gank hotspots from zKillboard and a ship suggestion.
- **Second opinion:** copies the plan as a request for any AI assistant to check for recent gate camps.
- Every plan is saved, with an HTML report.

![The route on the star map, with each system's security](docs/screenshot-route.png)

It never touches the EVE client. It only reads the public EVE API and zKillboard.

## Where it's heading

The Sell Planner is the first tool. More will follow: an exploration logger is in the works (see [docs/exploration-logger.md](docs/exploration-logger.md)).

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/AdilDani/eve-tool/issues/new/choose).

## Build from source

```bash
npm install
npm start
```

More detail is in [docs/development.md](docs/development.md).
