// One game between host ('h') and guest ('g'), as plain data that can be saved and sent.
//
// Each player keeps their fleet on their own device. The shooter adds a volley to the log; the
// defender, who alone knows where the ships are, fills in the result. Both sides send their whole
// public state and merge what they receive, so a lost or repeated message never breaks the game.
// The host decides the game number, the rules and who fires first; the guest follows.

import {
  N,
  derive,
  fleetReady,
  fleetSpec,
  fits,
  normalizeRules,
  other,
  resolve,
  sameRules,
  volleyProblem,
} from './rules.js';

export function firstFor(gid, seed) {
  return (gid + seed) % 2 === 0 ? 'h' : 'g';
}

export function newGame(gid, rules, first) {
  const r = normalizeRules(rules);
  return {
    gid,
    rules: r,
    first,
    fleet: fleetSpec(r).map(() => null),
    ready: false,
    log: [],
    resign: null,
    again: false,
    peer: { ready: false, fleet: null, again: false },
  };
}

export function info(g) {
  const d = derive(g.rules, g.first, g.log);
  const winner = d.winner || (g.resign ? other(g.resign) : null);
  let phase = 'place';
  if (g.ready && g.peer.ready) phase = winner ? 'over' : 'battle';
  else if (g.resign) phase = 'over';
  return Object.assign(d, { phase, winner });
}

export function fire(g, me, cells) {
  const d = info(g);
  if (d.phase !== 'battle') return false;
  if (volleyProblem(d, me, cells)) return false;
  g.log.push({ by: me, cells: cells.slice(), res: null });
  return true;
}

// What this player tells the other. The fleet stays private until the game is over.
export function publicState(g, me) {
  const over = info(g).phase === 'over';
  const out = {
    gid: g.gid,
    ready: g.ready,
    log: g.log,
    resign: g.resign === me ? me : null,
    again: g.again,
    fleet: over ? g.fleet : null,
  };
  if (me === 'h') {
    out.rules = g.rules;
    out.first = g.first;
  }
  return out;
}

function cleanRes(res, n) {
  if (!res || !Array.isArray(res.hits) || res.hits.length !== n || !Array.isArray(res.sunk)) return null;
  return {
    hits: res.hits.map((h) => (h ? 1 : 0)),
    sunk: res.sunk
      .filter((s) => s && Number.isInteger(s.id) && Array.isArray(s.cells))
      .map((s) => ({ id: s.id, cells: s.cells.filter((c) => Number.isInteger(c) && c >= 0 && c < N * N) })),
    over: Boolean(res.over),
  };
}

function cleanFleet(fleet, spec) {
  if (!Array.isArray(fleet) || fleet.length !== spec.length) return null;
  const out = fleet.map((p, id) => (p && fits(p, spec[id].size) ? { r: p.r, c: p.c, v: Boolean(p.v) } : null));
  return out.every(Boolean) ? out : null;
}

// Merge the other player's state into ours. Returns { game, changed, reset }.
export function applyPeer(game, me, msg) {
  let g = game;
  let changed = false;
  let reset = false;

  if (me === 'g') {
    const rules = normalizeRules(msg.rules);
    const first = msg.first === 'h' || msg.first === 'g' ? msg.first : null;
    if (!Number.isInteger(msg.gid) || !first) return { game: g, changed, reset };
    if (msg.gid !== g.gid || !sameRules(rules, g.rules) || first !== g.first) {
      g = newGame(msg.gid, rules, first);
      changed = true;
      reset = true;
    }
  }
  if (msg.gid !== g.gid) return { game: g, changed, reset };

  const set = (obj, key, value) => {
    if (obj[key] !== value) {
      obj[key] = value;
      changed = true;
    }
  };
  set(g.peer, 'ready', Boolean(msg.ready));
  set(g.peer, 'again', Boolean(msg.again));
  if (msg.resign === other(me) && !g.resign) set(g, 'resign', msg.resign);

  // Volleys: the shooter owns the squares, the defender owns the result.
  const theirs = Array.isArray(msg.log) ? msg.log : [];
  for (let i = 0; i < theirs.length; i++) {
    const b = theirs[i];
    if (!b || (b.by !== 'h' && b.by !== 'g') || !Array.isArray(b.cells)) break;
    const a = g.log[i];
    if (a) {
      if (a.by !== b.by || a.cells.join() !== b.cells.join()) break;
      if (a.by === me && !a.res && b.res) {
        const res = cleanRes(b.res, a.cells.length);
        if (res) {
          a.res = res;
          changed = true;
        }
      }
      continue;
    }
    if (b.by === me) break; // a volley of ours we no longer have: ignore the rest
    const d = info(g);
    if (d.phase !== 'battle' || volleyProblem(d, b.by, b.cells)) break;
    const res = resolve(g.fleet, d.spec, Array.from(d.fired[b.by]), b.cells);
    g.log.push({ by: b.by, cells: b.cells.slice(), res });
    changed = true;
  }

  if (info(g).phase === 'over' && !g.peer.fleet) {
    const fleet = cleanFleet(msg.fleet, fleetSpec(g.rules));
    if (fleet) {
      g.peer.fleet = fleet;
      changed = true;
    }
  }
  return { game: g, changed, reset };
}

// Host only: start the next game once both players asked for a rematch.
export function hostAdvance(g, seed) {
  if (info(g).phase === 'over' && g.again && g.peer.again) {
    return newGame(g.gid + 1, g.rules, firstFor(g.gid + 1, seed));
  }
  return g;
}

export function readyToLock(g) {
  return fleetReady(g.fleet, fleetSpec(g.rules), g.rules);
}

// Has anything happened that would be lost by starting over?
export function inProgress(g) {
  return g.ready || g.peer.ready || g.log.length > 0;
}
