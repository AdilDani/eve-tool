# Exploration Logger

Not in the installed app yet: it runs when you start EVE Tool from source (`npm start`). It logs every session, system, signature, site, container, hack attempt and loot while you play, through clipboard copies and hotkeys, with a small overlay on top of EVE. It reports ISK per hour, fail rates, ISK lost to blown containers and spawn statistics.

It never sends input to the EVE client. It reads your clipboard and EVE's own chat log files, calls the public EVE API (ESI), and listens to your hotkeys.

## In EVE

- **Windowed or Fixed Window mode.** The overlay cannot sit on top of full screen.
- **Settings > Chat > Log chat to file: on.** The app reads the current system from the Local chat log. It applies from your next login.

## Optional: EVE login

Lets the app see your system as a backup for the chat log, pause the session while docked, check your assets after a session, and match loot to wallet sales. Read-only. Everything else works without it.

1. At [developers.eveonline.com](https://developers.eveonline.com), create an application.
2. Connection type: Authentication & API Access. Callback URL: `http://localhost:51515/callback`.
3. Scopes: `esi-location.read_location.v1 esi-location.read_ship_type.v1 esi-location.read_online.v1 esi-assets.read_assets.v1 esi-wallet.read_character_wallet.v1`.
4. In the app, Settings > EVE login: paste the Client ID (saved in `config.json` in the data folder when installed, or beside the code when run from source, where git ignores it; see `config.example.json`) and press Log in with EVE. No secret key is used.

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
