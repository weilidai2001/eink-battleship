// Two sessions playing whole games over a simulated relay that drops, repeats and reorders
// messages. Both sides must end with the same log and the same winner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { N, fleetSpec, normalizeRules, randomFleet, shipCells } from '../js/rules.js';
import { fire, firstFor, info, newGame } from '../js/match.js';
import { Session } from '../js/session.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function world(seed, rules, opts) {
  const o = Object.assign({ drop: 0.25, dup: 0.2, delay: 400 }, opts);
  const rand = rng(seed);
  let now = 0;
  const queue = [];
  const players = {};
  const clock = () => now;
  const sendFrom = (from) => (msg) => {
    const to = from === 'h' ? 'g' : 'h';
    const copies = rand() < o.dup ? 2 : 1;
    for (let k = 0; k < copies; k++) {
      if (rand() < o.drop) continue;
      queue.push({ at: now + Math.floor(rand() * o.delay), to, msg: JSON.parse(JSON.stringify(msg)) });
    }
  };
  const hostSeed = seed % 2;
  players.h = new Session({ role: 'h', seed: hostSeed, game: newGame(1, rules, firstFor(1, hostSeed)), send: sendFrom('h'), now: clock });
  players.g = new Session({ role: 'g', game: newGame(0, normalizeRules({}), null), send: sendFrom('g'), now: clock });

  function step(ms) {
    now += ms;
    queue.sort((a, b) => a.at - b.at);
    while (queue.length && queue[0].at <= now) {
      const m = queue.shift();
      if (players[m.to]) players[m.to].handle(m.msg);
    }
    if (now % 3000 < ms) {
      players.h.tick();
      players.g.tick();
    }
  }

  return { players, step, rand, get now() { return now; }, set: (role, s) => { players[role] = s; }, sendFrom, clock };
}

// Each side: place a random fleet, lock it, then fire at random unexplored squares.
function act(w, role) {
  const s = w.players[role];
  const g = s.game;
  if (!g.gid) return;
  const d = info(g);
  if (d.phase === 'place' && !g.ready) {
    s.update((gg) => {
      gg.fleet = randomFleet(fleetSpec(gg.rules), gg.rules, w.rand);
    }, true);
    s.update((gg) => {
      gg.ready = true;
    });
    return;
  }
  if (d.phase === 'battle' && d.turn === role && !d.pending) {
    const open = [];
    for (let i = 0; i < N * N; i++) if (!d.fired[role].has(i)) open.push(i);
    const cells = [];
    while (cells.length < d.shots) cells.push(open.splice(Math.floor(w.rand() * open.length), 1)[0]);
    s.update((gg) => (fire(gg, role, cells) ? undefined : false));
  }
}

function strip(log) {
  return JSON.stringify(log.map((v) => [v.by, v.cells, v.res]));
}

function runGame(w, maxMs) {
  for (let t = 0; t < maxMs; t += 50) {
    w.step(50);
    act(w, 'h');
    act(w, 'g');
    const a = info(w.players.h.game);
    const b = info(w.players.g.game);
    if (a.phase === 'over' && b.phase === 'over' && strip(w.players.h.game.log) === strip(w.players.g.game.log)) {
      // let the fleets reveal
      for (let k = 0; k < 200 && !(w.players.h.game.peer.fleet && w.players.g.game.peer.fleet); k++) w.step(50);
      return true;
    }
  }
  return false;
}

function checkOutcome(w) {
  const h = w.players.h.game;
  const g = w.players.g.game;
  assert.equal(h.gid, g.gid);
  assert.equal(strip(h.log), strip(g.log));
  const a = info(h);
  const b = info(g);
  assert.equal(a.winner, b.winner);
  // The loser's whole fleet really was hit.
  const loserGame = a.winner === 'h' ? g : h;
  const spec = fleetSpec(loserGame.rules);
  const hitSquares = a.fired[a.winner];
  loserGame.fleet.forEach((p, id) => {
    for (const c of shipCells(p, spec[id].size)) assert.ok(hitSquares.has(c), 'loser ship square ' + c + ' was hit');
  });
  // Each side ends up seeing the other's fleet.
  assert.deepEqual(h.peer.fleet, g.fleet);
  assert.deepEqual(g.peer.fleet, h.fleet);
}

for (const shots of ['one', 'streak', 'salvo']) {
  for (const fleet of ['classic', 'ten']) {
    test(`a full game converges over a lossy relay: ${shots}, ${fleet}`, () => {
      for (let seed = 1; seed <= 6; seed++) {
        const rules = normalizeRules({ shots, fleet, touch: fleet === 'classic' });
        const w = world(seed * 7 + shots.length, rules);
        assert.ok(runGame(w, 20 * 60 * 1000), 'game finished, seed ' + seed);
        checkOutcome(w);
        assert.deepEqual(w.players.g.game.rules, rules);
      }
    });
  }
}

test('rematch: both ask, the host starts game 2 and the first player alternates', () => {
  const w = world(42, normalizeRules({}));
  assert.ok(runGame(w, 20 * 60 * 1000));
  const first1 = w.players.h.game.first;
  w.players.h.update((g) => {
    g.again = true;
  });
  w.players.g.update((g) => {
    g.again = true;
  });
  for (let k = 0; k < 400 && w.players.g.game.gid !== 2; k++) w.step(50);
  assert.equal(w.players.h.game.gid, 2);
  assert.equal(w.players.g.game.gid, 2);
  assert.notEqual(w.players.h.game.first, first1);
  assert.equal(info(w.players.g.game).phase, 'place');
  assert.ok(runGame(w, 20 * 60 * 1000));
  checkOutcome(w);
});

test('a page reload mid-game resumes from saved state', () => {
  const w = world(7, normalizeRules({ shots: 'streak' }));
  // play until a few volleys are in
  for (let t = 0; t < 10 * 60 * 1000 && w.players.h.game.log.length < 12; t += 50) {
    w.step(50);
    act(w, 'h');
    act(w, 'g');
  }
  assert.ok(w.players.h.game.log.length >= 12);
  // guest reloads: a new Session from what was saved (deep copy), new instance id
  const saved = JSON.parse(JSON.stringify({ game: w.players.g.game, rev: w.players.g.rev }));
  w.set('g', new Session({ role: 'g', game: saved.game, rev: saved.rev, send: w.sendFrom('g'), now: w.clock }));
  assert.ok(runGame(w, 20 * 60 * 1000));
  checkOutcome(w);
});

test('resigning ends the game for both and reveals fleets', () => {
  const w = world(9, normalizeRules({}));
  for (let t = 0; t < 60000 && info(w.players.h.game).phase !== 'battle'; t += 50) {
    w.step(50);
    act(w, 'h');
    act(w, 'g');
  }
  w.players.g.update((g) => {
    g.resign = 'g';
  });
  for (let k = 0; k < 400 && !(w.players.h.game.peer.fleet && w.players.g.game.peer.fleet); k++) w.step(50);
  assert.equal(info(w.players.h.game).winner, 'h');
  assert.equal(info(w.players.g.game).winner, 'h');
  assert.equal(info(w.players.h.game).phase, 'over');
  assert.deepEqual(w.players.h.game.peer.fleet, w.players.g.game.fleet);
});

test('the guest follows when the host changes the rules', () => {
  const w = world(11, normalizeRules({}));
  for (let k = 0; k < 200; k++) w.step(50);
  assert.equal(w.players.g.game.gid, 1);
  const salvo = normalizeRules({ shots: 'salvo', fleet: 'ten', touch: false });
  w.players.h.update((g) => newGame(g.gid + 1, salvo, firstFor(g.gid + 1, 0)));
  for (let k = 0; k < 400 && w.players.g.game.gid !== 2; k++) w.step(50);
  assert.equal(w.players.g.game.gid, 2);
  assert.deepEqual(w.players.g.game.rules, salvo);
  assert.equal(w.players.g.game.fleet.length, 10);
});

test('a forged volley out of turn is ignored', () => {
  const w = world(13, normalizeRules({}), { drop: 0, dup: 0 });
  for (let t = 0; t < 60000; t += 50) {
    w.step(50);
    if (info(w.players.h.game).phase === 'battle' && info(w.players.g.game).phase === 'battle') break;
    act(w, 'h');
    act(w, 'g');
  }
  const d = info(w.players.h.game);
  assert.equal(w.players.h.game.log.length, 0);
  const cheater = d.turn === 'h' ? 'g' : 'h';
  const victim = w.players[cheater === 'h' ? 'g' : 'h'];
  const g = victim.game;
  victim.handle({
    t: 'st', inst: 'evil', rev: 999, seen: 0, gid: g.gid, rules: g.rules, first: g.first, ready: true,
    log: [{ by: cheater, cells: [0], res: null }],
  });
  assert.equal(victim.game.log.length, 0);
  assert.equal(victim.game.gid, g.gid);
});
