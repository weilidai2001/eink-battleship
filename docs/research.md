# Research: Battleship rules and existing games (December 2026)

Goal: two people play Battleship against each other, one on a Boox Note Air 2 (10.3" black-and-white
e-ink, Android 11) and one on a laptop, both online and on the same network. The game must be a
static page (GitHub Pages, no server of our own).

## The rules

The classic game ([Wikipedia](https://en.wikipedia.org/wiki/Battleship_(game)),
[Milton Bradley rules](https://www.cs.nmsu.edu/~bdu/TA/487/brules.htm),
[Hasbro rules](https://consumercare.hasbro.com/api/download/F4527_en-us)):

- Each player has a 10×10 grid, rows A–J and columns 1–10, plus a second grid to track their shots.
- Fleet (1990 Milton Bradley edition): Carrier 5, Battleship 4, Cruiser 3, Submarine 3, Destroyer 2.
- Ships go across or down, never diagonally, and never overlap. The classic rules don't say ships
  must be kept apart, so touching is allowed.
- Players take turns calling one square. The defender answers hit or miss and announces when a ship
  is sunk. Sinking the whole fleet wins.

Variants found and adopted as host options:

| Variant | Where | In this game |
|---|---|---|
| **Salvo**: one shot per ship still afloat, all called at once | 1931 edition and the modern Milton Bradley rules ([Wikipedia](https://en.wikipedia.org/wiki/Battleship_(game))) | "Salvo" |
| **Fire again after a hit**: keep shooting until you miss | Common house rule and a requested option on [Board Game Arena](https://forum.boardgamearena.com/viewtopic.php?p=181796) | "Fire again after a hit" |
| **Ten ships, no touching**: 4-3-3-2-2-2-1-1-1-1 with a square of water around every ship | The traditional Russian/Eastern European version | "Ten ships" + "Ships may not touch" |

## What existing games do

| Game | Notes |
|---|---|
| [CrazyGames Battleship](https://www.crazygames.com/game/battleship) (Hasbro) | Mouse-driven, colour, animated; a sunk ship is revealed in red. |
| [dofy/battleship](https://github.com/dofy/battleship) (Next.js + Socket.IO) | Room code or invite link, Random placement button, optional "click the same square again to confirm" firing, rematch vote. Needs a server. |
| [ThilakshanArulnesan/battleShip](https://github.com/ThilakshanArulnesan/battleShip) | Click a square to start a ship there, click again to rotate; configurable shots per turn. Two clients on one Node server. |
| [bgtti/battleship](https://github.com/bgtti/battleship) | Drag-and-drop placement (needs a touch polyfill on phones), both boards on screen, X for hits. |

Patterns worth copying: a room code plus invite link, random placement, tap-again-to-rotate, tap
again to confirm a shot, both boards visible, revealing a ship when it sinks, rematch by vote.
Patterns to avoid on e-ink: drag-and-drop (laggy and imprecise on e-ink), colour as the only
signal, explosion animations.

## The e-ink browser

Onyx ships Boox devices with its own WebView, which can't be updated from Google Play
([Boox forum](https://help.boox.com/hc/en-us/community/posts/360076247532-Issue-with-bundled-WebView-implementation)),
so the browser engine can be well behind desktop Chrome. The sister
[e-ink chess](https://github.com/weilidai2001/eink-chess) project already had to drop CSS `inset`,
`aspect-ratio` and `max()` for it. So:

- JavaScript is written to ES2018 (checked with acorn): no optional chaining, `??` or class fields.
- No CSS `inset`, `aspect-ratio`, `min()/max()/clamp()` or flex `gap`.
- The `mqtt.js` bundle used by tank-wars needs optional chaining and private fields, so this game
  has its own small MQTT 3.1.1 client instead.

## Networking

The tank-wars game connects players through public MQTT brokers over secure WebSockets, with a
room code and separate host-to-guest and guest-to-host topics. This game keeps that design and
changes three things:

1. **All brokers at once.** Tank-wars tries brokers in order, so two players can end up on different
   brokers and never meet. Here each device connects to every broker and publishes to all of them.
2. **A broker on port 443.** Some networks (the one this was built on included) block the brokers'
   ports 8084 and 8884. `public.cloud.shiftr.io` serves MQTT over WebSockets on 443.
3. **State sync instead of events.** Each device sends its whole public state (a log of volleys)
   with a revision number; heartbeats say which revision each side has seen, and whoever is behind
   gets the state again. Lost, duplicated or reordered messages and page reloads all recover. The
   tests play full games over a simulated relay that drops 25% and duplicates 20% of messages.

Each device keeps its own fleet private: the shooter sends squares, the defender answers hit, miss
or sunk. Fleets are only exchanged when the game ends.
