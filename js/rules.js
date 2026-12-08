// The rules: grid, fleets, placement and what a volley does. No DOM, no network.
// Written in ES2018 so it runs in the older WebViews e-ink tablets ship with.

export const N = 10;
export const ROWS = 'ABCDEFGHIJ';

export const DEFAULT_RULES = { shots: 'one', fleet: 'classic', touch: true };

const FLEETS = {
  classic: [['Carrier', 5], ['Battleship', 4], ['Cruiser', 3], ['Submarine', 3], ['Destroyer', 2]],
  ten: [
    ['Battleship', 4],
    ['Cruiser', 3],
    ['Cruiser', 3],
    ['Destroyer', 2],
    ['Destroyer', 2],
    ['Destroyer', 2],
    ['Patrol boat', 1],
    ['Patrol boat', 1],
    ['Patrol boat', 1],
    ['Patrol boat', 1],
  ],
};

export const RULE_CHOICES = {
  shots: [
    ['one', 'One shot a turn'],
    ['streak', 'Fire again after a hit'],
    ['salvo', 'Salvo: one shot per ship afloat'],
  ],
  fleet: [
    ['classic', 'Five ships (5 4 3 3 2)'],
    ['ten', 'Ten ships (4 3 3 2 2 2 1 1 1 1)'],
  ],
  touch: [
    [true, 'Ships may touch'],
    [false, 'Ships may not touch'],
  ],
};

export const other = (p) => (p === 'h' ? 'g' : 'h');

export function normalizeRules(r) {
  const src = r && typeof r === 'object' ? r : {};
  const pick = (key) => {
    const ok = RULE_CHOICES[key].some((c) => c[0] === src[key]);
    return ok ? src[key] : DEFAULT_RULES[key];
  };
  return { shots: pick('shots'), fleet: pick('fleet'), touch: pick('touch') };
}

export function sameRules(a, b) {
  return Boolean(a && b) && a.shots === b.shots && a.fleet === b.fleet && a.touch === b.touch;
}

export function rulesSummary(rules) {
  const label = (key) => RULE_CHOICES[key].find((c) => c[0] === rules[key])[1];
  return [label('shots').split(':')[0], label('fleet').split(' (')[0], label('touch')].join(' · ');
}

export function fleetSpec(rules) {
  return FLEETS[rules.fleet].map((entry, id) => ({ id, name: entry[0], size: entry[1] }));
}

export function cellName(i) {
  return ROWS[Math.floor(i / N)] + ((i % N) + 1);
}

// A placement is { r, c, v }: the bow's row and column, and whether it runs down (v) or right.
export function shipCells(p, size) {
  const out = [];
  for (let k = 0; k < size; k++) out.push(p.v ? (p.r + k) * N + p.c : p.r * N + p.c + k);
  return out;
}

export function fits(p, size) {
  if (!p || !Number.isInteger(p.r) || !Number.isInteger(p.c) || p.r < 0 || p.c < 0) return false;
  return p.v ? p.r + size <= N && p.c < N : p.c + size <= N && p.r < N;
}

// Put the bow on the tapped square, sliding the ship back inside the grid if it would hang off.
export function fit(r, c, v, size) {
  return {
    r: v ? Math.min(r, N - size) : r,
    c: v ? c : Math.min(c, N - size),
    v: Boolean(v),
  };
}

export function around(i) {
  const r = Math.floor(i / N);
  const c = i % N;
  const out = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr;
      const cc = c + dc;
      if ((dr || dc) && rr >= 0 && rr < N && cc >= 0 && cc < N) out.push(rr * N + cc);
    }
  }
  return out;
}

// Squares next to a ship (diagonals included), not counting the ship itself.
export function border(cells) {
  const own = new Set(cells);
  const out = new Set();
  for (const c of cells) for (const n of around(c)) if (!own.has(n)) out.add(n);
  return Array.from(out);
}

// Map of square -> ship id for every placed ship.
export function occupancy(fleet, spec) {
  const map = new Map();
  fleet.forEach((p, id) => {
    if (p) for (const c of shipCells(p, spec[id].size)) map.set(c, id);
  });
  return map;
}

// Why ship `id` cannot go at `p` ('off', 'overlap', 'touch'), or null if it can.
export function problem(fleet, spec, rules, id, p) {
  if (!fits(p, spec[id].size)) return 'off';
  const taken = new Map();
  fleet.forEach((q, j) => {
    if (q && j !== id) for (const c of shipCells(q, spec[j].size)) taken.set(c, j);
  });
  const cells = shipCells(p, spec[id].size);
  for (const c of cells) if (taken.has(c)) return 'overlap';
  if (!rules.touch) {
    for (const c of cells) for (const n of around(c)) if (taken.has(n)) return 'touch';
  }
  return null;
}

export function fleetReady(fleet, spec, rules) {
  return (
    Array.isArray(fleet) &&
    fleet.length === spec.length &&
    spec.every((s) => fleet[s.id] && !problem(fleet, spec, rules, s.id, fleet[s.id]))
  );
}

export function randomFleet(spec, rules, rand) {
  const random = rand || Math.random;
  const order = spec.slice().sort((a, b) => b.size - a.size);
  for (let attempt = 0; attempt < 500; attempt++) {
    const fleet = spec.map(() => null);
    let ok = true;
    for (const s of order) {
      let placed = false;
      for (let t = 0; t < 400 && !placed; t++) {
        const v = random() < 0.5;
        const p = fit(Math.floor(random() * N), Math.floor(random() * N), v, s.size);
        if (!problem(fleet, spec, rules, s.id, p)) {
          fleet[s.id] = p;
          placed = true;
        }
      }
      if (!placed) {
        ok = false;
        break;
      }
    }
    if (ok) return fleet;
  }
  throw new Error('Could not place the fleet');
}

// The defender answers a volley. `before` holds every square the shooter had already fired at.
// Returns { hits: [0|1 per shot], sunk: [{ id, cells }], over: whether the whole fleet is gone }.
export function resolve(fleet, spec, before, cells) {
  const owner = occupancy(fleet, spec);
  const shot = new Set(before);
  for (const c of cells) shot.add(c);
  const hits = cells.map((c) => (owner.has(c) ? 1 : 0));
  const struck = [];
  for (const c of cells) {
    const id = owner.get(c);
    if (id !== undefined && struck.indexOf(id) < 0) struck.push(id);
  }
  const sunk = [];
  for (const id of struck) {
    const sc = shipCells(fleet[id], spec[id].size);
    if (sc.every((c) => shot.has(c))) sunk.push({ id, cells: sc });
  }
  const over = spec.every((s) => shipCells(fleet[s.id], s.size).every((c) => shot.has(c)));
  return { hits, sunk, over };
}

// Replay the volley log: whose turn it is, who has won, what each side has fired at and lost.
// log entries are { by: 'h' | 'g', cells: [square...], res: null | resolve() result }.
export function derive(rules, first, log) {
  const spec = fleetSpec(rules);
  const fired = { h: new Set(), g: new Set() };
  const lost = { h: [], g: [] };
  const hits = { h: 0, g: 0 };
  let turn = first;
  let winner = null;
  let pending = false;
  let valid = 0;
  for (const v of log) {
    if (winner || pending || v.by !== turn) break;
    valid++;
    for (const c of v.cells) fired[v.by].add(c);
    if (!v.res) {
      pending = true;
      continue;
    }
    for (const s of v.res.sunk) lost[other(v.by)].push(s.id);
    hits[v.by] += v.res.hits.reduce((a, b) => a + b, 0);
    if (v.res.over) {
      winner = v.by;
      continue;
    }
    const again = rules.shots === 'streak' && v.res.hits.some(Boolean);
    if (!again) turn = other(turn);
  }
  const allowed = (p) => {
    const want = rules.shots === 'salvo' ? spec.length - lost[p].length : 1;
    return Math.max(0, Math.min(want, N * N - fired[p].size));
  };
  return {
    spec,
    turn: winner ? null : turn,
    pending,
    winner,
    fired,
    lost,
    hits,
    valid,
    shots: winner || !fired[turn] ? 0 : allowed(turn),
  };
}

// Why `by` may not fire `cells` now, or null if the volley is legal.
export function volleyProblem(d, by, cells) {
  if (d.winner) return 'over';
  if (d.pending) return 'pending';
  if (d.turn !== by) return 'turn';
  if (!Array.isArray(cells) || cells.length < 1 || cells.length > d.shots) return 'count';
  const seen = new Set();
  for (const c of cells) {
    if (!Number.isInteger(c) || c < 0 || c >= N * N || seen.has(c) || d.fired[by].has(c)) return 'square';
    seen.add(c);
  }
  return null;
}
