import test from 'node:test';
import assert from 'node:assert/strict';
import {
  N,
  border,
  cellName,
  derive,
  fit,
  fleetReady,
  fleetSpec,
  normalizeRules,
  problem,
  randomFleet,
  resolve,
  shipCells,
  volleyProblem,
} from '../js/rules.js';

const classic = normalizeRules({});
const ten = normalizeRules({ fleet: 'ten', touch: false });

// Small deterministic RNG so failures reproduce.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('cell names run A1 to J10', () => {
  assert.equal(cellName(0), 'A1');
  assert.equal(cellName(9), 'A10');
  assert.equal(cellName(16), 'B7');
  assert.equal(cellName(99), 'J10');
});

test('fleets have the classic sizes', () => {
  assert.deepEqual(fleetSpec(classic).map((s) => s.size), [5, 4, 3, 3, 2]);
  assert.deepEqual(fleetSpec(ten).map((s) => s.size), [4, 3, 3, 2, 2, 2, 1, 1, 1, 1]);
});

test('normalizeRules fills defaults and rejects junk', () => {
  assert.deepEqual(normalizeRules(null), { shots: 'one', fleet: 'classic', touch: true });
  assert.deepEqual(normalizeRules({ shots: 'salvo', fleet: 'nope', touch: 'x' }), { shots: 'salvo', fleet: 'classic', touch: true });
});

test('fit slides a ship back onto the board', () => {
  assert.deepEqual(fit(0, 8, false, 5), { r: 0, c: 5, v: false });
  assert.deepEqual(fit(9, 0, true, 3), { r: 7, c: 0, v: true });
  assert.deepEqual(fit(4, 4, true, 2), { r: 4, c: 4, v: true });
});

test('ship cells run right or down', () => {
  assert.deepEqual(shipCells({ r: 1, c: 2, v: false }, 3), [12, 13, 14]);
  assert.deepEqual(shipCells({ r: 1, c: 2, v: true }, 3), [12, 22, 32]);
});

test('placement problems: off the board, overlap, touching', () => {
  const spec = fleetSpec(classic);
  const fleet = spec.map(() => null);
  fleet[0] = { r: 0, c: 0, v: false }; // carrier A1-A5
  assert.equal(problem(fleet, spec, classic, 1, { r: 0, c: 7, v: false }), 'off');
  assert.equal(problem(fleet, spec, classic, 1, { r: 0, c: 4, v: true }), 'overlap');
  assert.equal(problem(fleet, spec, classic, 1, { r: 1, c: 0, v: false }), null); // touching is fine
  const strict = normalizeRules({ touch: false });
  assert.equal(problem(fleet, spec, strict, 1, { r: 1, c: 0, v: false }), 'touch');
  assert.equal(problem(fleet, spec, strict, 1, { r: 1, c: 5, v: false }), 'touch'); // diagonal
  assert.equal(problem(fleet, spec, strict, 1, { r: 2, c: 0, v: false }), null);
  // a ship never clashes with its own old position
  assert.equal(problem(fleet, spec, classic, 0, { r: 0, c: 1, v: false }), null);
});

test('random fleets are always legal', () => {
  for (const rules of [classic, ten, normalizeRules({ touch: false })]) {
    const spec = fleetSpec(rules);
    for (let seed = 1; seed <= 300; seed++) {
      const fleet = randomFleet(spec, rules, rng(seed));
      assert.ok(fleetReady(fleet, spec, rules), `seed ${seed} ${JSON.stringify(rules)}`);
    }
  }
});

test('resolve reports hits, sinks and the end of the fleet', () => {
  const spec = fleetSpec(classic);
  const fleet = [
    { r: 0, c: 0, v: false },
    { r: 2, c: 0, v: false },
    { r: 4, c: 0, v: false },
    { r: 6, c: 0, v: false },
    { r: 8, c: 0, v: false },
  ];
  assert.deepEqual(resolve(fleet, spec, [], [99]), { hits: [0], sunk: [], over: false });
  assert.deepEqual(resolve(fleet, spec, [], [80]), { hits: [1], sunk: [], over: false });
  assert.deepEqual(resolve(fleet, spec, [80], [81]), { hits: [1], sunk: [{ id: 4, cells: [80, 81] }], over: false });
  // a salvo that finishes two ships at once
  const r = resolve(fleet, spec, [80, 60, 61], [81, 62, 55]);
  assert.deepEqual(r.hits, [1, 1, 0]);
  assert.deepEqual(r.sunk.map((s) => s.id), [4, 3]);
  // last ship square ends the game
  const every = [];
  fleet.forEach((p, id) => every.push(...shipCells(p, spec[id].size)));
  const last = every.pop();
  assert.equal(resolve(fleet, spec, every, [last]).over, true);
});

test('border lists the open water around a sunk ship', () => {
  assert.deepEqual(border([0, 1]).sort((a, b) => a - b), [2, 10, 11, 12]);
  assert.equal(border([44, 54, 64]).length, 12);
});

function play(rules, firstVolleys) {
  // volleys: list of [by, cells, res]
  return firstVolleys.map(([by, cells, res]) => ({ by, cells, res }));
}

test('turns alternate with one shot a turn', () => {
  const log = play(classic, [
    ['h', [0], { hits: [1], sunk: [], over: false }],
    ['g', [5], { hits: [0], sunk: [], over: false }],
  ]);
  const d = derive(classic, 'h', log);
  assert.equal(d.turn, 'h');
  assert.equal(d.shots, 1);
  assert.equal(d.hits.h, 1);
});

test('fire again after a hit keeps the turn until a miss', () => {
  const streak = normalizeRules({ shots: 'streak' });
  let d = derive(streak, 'h', play(streak, [['h', [0], { hits: [1], sunk: [], over: false }]]));
  assert.equal(d.turn, 'h');
  d = derive(streak, 'h', play(streak, [
    ['h', [0], { hits: [1], sunk: [], over: false }],
    ['h', [1], { hits: [0], sunk: [], over: false }],
  ]));
  assert.equal(d.turn, 'g');
});

test('salvo gives one shot per ship afloat', () => {
  const salvo = normalizeRules({ shots: 'salvo' });
  let d = derive(salvo, 'g', []);
  assert.equal(d.shots, 5);
  d = derive(salvo, 'g', play(salvo, [['g', [0, 1, 2, 3, 4], { hits: [1, 1, 0, 0, 0], sunk: [{ id: 4, cells: [0, 1] }], over: false }]]));
  // host lost its destroyer, so it now has four shots
  assert.equal(d.turn, 'h');
  assert.equal(d.shots, 4);
});

test('a pending volley blocks the next one; a finished fleet ends the game', () => {
  let d = derive(classic, 'h', [{ by: 'h', cells: [3], res: null }]);
  assert.equal(d.pending, true);
  assert.equal(volleyProblem(d, 'g', [4]), 'pending');
  d = derive(classic, 'h', [{ by: 'h', cells: [3], res: { hits: [1], sunk: [], over: true } }]);
  assert.equal(d.winner, 'h');
  assert.equal(d.turn, null);
  assert.equal(volleyProblem(d, 'g', [4]), 'over');
});

test('volleyProblem rejects bad volleys', () => {
  const d = derive(classic, 'h', [
    { by: 'h', cells: [3], res: { hits: [0], sunk: [], over: false } },
    { by: 'g', cells: [3], res: { hits: [0], sunk: [], over: false } },
  ]);
  assert.equal(volleyProblem(d, 'g', [4]), 'turn');
  assert.equal(volleyProblem(d, 'h', [3]), 'square'); // already fired there
  assert.equal(volleyProblem(d, 'h', [4, 5]), 'count');
  assert.equal(volleyProblem(d, 'h', [N * N]), 'square');
  assert.equal(volleyProblem(d, 'h', [4]), null);
});
