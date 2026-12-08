# E-ink Battleship

Two-player Battleship over the internet, one player per device, made for a black-and-white e-ink
tablet (Boox Note Air 2) facing a laptop, and playable in any browser. Static files, no build step,
no dependencies, no server of its own.

**Play:** https://weilidai2001.github.io/eink-battleship/

## How it works

1. On one device tap **Host a game**, pick the rules, and read out the four-digit room code.
2. On the other device tap **Join a game** and type the code on the big keypad.
3. Place your fleet (tap squares, or **Shuffle**), tap **Ready**, then take turns firing.

Both devices need the internet: they meet through public MQTT relays over secure WebSockets, the
same approach as the [tank-wars](https://github.com/weilidai2001/tank-wars-game) LAN mode. Each
device keeps its own fleet secret and answers the other's shots itself; fleets are shown to both
players when the game ends.

## Features

- Rules the host picks: one shot a turn, fire again after a hit, or Salvo (one shot per ship afloat);
  the classic five-ship fleet or ten ships; ships may or may not touch. Change them between games.
- Built for e-ink: pure black and white, no animation, large squares, tap-only controls (no drag),
  and only the squares that change are redrawn. **Menu → Clear ghosting** flashes the panel.
- Tap to aim and tap again to fire, so a stray tap never wastes a shot (one-tap firing is a menu
  option). Arrow keys and Enter work on a laptop.
- Survives the real world: lost or repeated messages, the tablet sleeping, or a page reload. The
  game is saved on every move and picks up where it left off.
- Rematches, resign, and a "Room is full" guard against a third device.

## On a Boox

Open the link in the browser, then use the browser menu's **Add to Home screen** for a full-screen
app. The **Normal** or **HD** refresh mode in the E-Ink Center shows the board best.

## Development

```bash
npm test     # rules, sync and full simulated games over a lossy relay (Node 18+)
npm start    # serves on http://localhost:8650
```

To play both sides on one computer, open the second tab with `?seat=b` so the two keep separate
saved games, e.g. `http://localhost:8650/?seat=b&join=1234`.

| File | What it does |
|---|---|
| `js/rules.js` | Grid, fleets, placement, shot results, whose turn it is |
| `js/match.js` | One game as plain data: firing, merging the other player's state |
| `js/session.js` | Keeps both devices in step over an unreliable relay |
| `js/net.js`, `js/mqtt.js` | Room topics on public MQTT brokers; a tiny MQTT client |
| `js/app.js` | Screens, boards, taps, layout |

[docs/research.md](docs/research.md) covers the rules research and the design choices. When you
change a file the app caches, bump `CACHE` in `sw.js` so installed copies update.

## License

MIT
