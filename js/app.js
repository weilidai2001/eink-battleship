// The interface: screens, boards, taps and the room connection.
// E-ink rules of thumb: no animation, no hover, big targets, and only repaint what changed.

import {
  DEFAULT_RULES,
  N,
  ROWS,
  RULE_CHOICES,
  border,
  cellName,
  fit,
  fleetSpec,
  normalizeRules,
  occupancy,
  other,
  problem,
  randomFleet,
  rulesSummary,
  shipCells,
} from './rules.js';
import { fire, firstFor, info, inProgress, newGame, readyToLock } from './match.js';
import { Session } from './session.js';
import { Relay } from './net.js';

const params = new URLSearchParams(location.search);
// ?seat=b keeps a second copy of the game apart, so two tabs on one computer can play each other.
const KEY = 'eink-battleship:v1' + (params.get('seat') ? ':' + params.get('seat').replace(/\W/g, '') : '');
const K = 10.7; // a board is 10 squares plus a 0.7-square label column

const $ = (sel, root) => (root || document).querySelector(sel);

let store = load();
let session = null;
let relay = null;
let beat = null;
let view = 'home'; // outside a room: 'home' | 'join'
let helpOpen = false;
let joinCode = '';
let sel = null; // ship id picked up while placing
let vertical = false;
let aim = [];
let cursor = -1; // keyboard cursor on the enemy board
let kbActive = false; // show the cursor only while the keyboard is in use
let notice = '';
let uiGid = null;
let openedAt = 0;
let wasMyTurn = false;
let wakeLock = null;
let boards = {};

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

// ---- DOM helpers: touch the DOM only when something changed --------------------

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setHTML(el, html) {
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}

function toggle(el, cls, on) {
  if (el.classList.contains(cls) !== Boolean(on)) el.classList.toggle(cls, Boolean(on));
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
}

// ---- storage -------------------------------------------------------------------

function load() {
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(KEY));
  } catch (err) {
    d = null;
  }
  if (!d || d.v !== 1) d = { v: 1 };
  d.settings = Object.assign({ oneTap: false }, d.settings);
  d.rules = normalizeRules(d.rules);
  if (!d.room || !d.game) {
    d.room = null;
    d.game = null;
    d.rev = 0;
  }
  return d;
}

function save() {
  if (session) {
    store.game = session.game;
    store.rev = session.rev;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch (err) {
    // private mode or full storage: the game still works, it just won't survive a reload
  }
}

// ---- room ------------------------------------------------------------------------

function role() {
  return store.room ? store.room.role : 'h';
}

function game() {
  return session ? session.game : store.game;
}

function hostGame() {
  const seed = Math.random() < 0.5 ? 0 : 1;
  const code = String(1000 + Math.floor(Math.random() * 9000));
  store.room = { code, role: 'h', id: 'h' + randomId(), seed, peerId: null };
  store.game = newGame(1, store.rules, firstFor(1, seed));
  store.rev = 0;
  save();
  openRoom();
}

function joinGame(code) {
  store.room = { code, role: 'g', id: 'g' + randomId(), seed: 0, peerId: null };
  store.game = newGame(0, DEFAULT_RULES, null); // game 0: waiting to hear from the host
  store.rev = 0;
  save();
  openRoom();
}

function openRoom() {
  closeRoom();
  const room = store.room;
  sel = null;
  aim = [];
  notice = '';
  openedAt = Date.now();
  uiGid = store.game.gid;
  session = new Session({
    role: room.role,
    seed: room.seed,
    game: store.game,
    rev: store.rev,
    send: (msg) => {
      if (relay) relay.send(msg);
    },
    onChange: onSessionChange,
  });
  relay = new Relay({
    code: room.code,
    role: room.role,
    id: room.id,
    onMessage: onNet,
    onStatus: () => render(),
    onUp: () => {
      if (!session) return;
      session.tick();
      session.push();
    },
  });
  relay.start();
  beat = setInterval(() => {
    if (!session) return;
    session.tick();
    render();
  }, 3000);
  requestWakeLock();
  render();
}

function closeRoom() {
  if (beat) clearInterval(beat);
  beat = null;
  if (relay) relay.stop();
  relay = null;
  session = null;
  releaseWakeLock();
}

function leaveRoom(sayBye) {
  const r = relay;
  if (r && sayBye !== false) r.send({ t: 'bye' });
  relay = null;
  closeRoom();
  if (r) setTimeout(() => r.stop(), 500);
  store.room = null;
  store.game = null;
  store.rev = 0;
  save();
  view = 'home';
  helpOpen = false;
  if (location.search) history.replaceState(null, '', location.pathname + (params.get('seat') ? '?seat=' + params.get('seat') : ''));
  render();
}

function onNet(msg) {
  if (!session || !store.room) return;
  const room = store.room;
  if (msg.to && msg.to !== room.id) return;
  if (msg.t === 'full') {
    if (room.role === 'g' && !room.peerId) {
      const code = room.code;
      leaveRoom(false);
      openModal({
        title: 'Room is full',
        body: '<p>Room ' + esc(code) + ' already has two players. Check the code on the host device.</p>',
        buttons: [{ label: 'OK', value: true, primary: true }],
      });
    }
    return;
  }
  if (msg.t === 'bye') {
    if (msg.from === room.peerId) {
      session.lastSeen = 0;
      render();
    }
    return;
  }
  if (room.role === 'h') {
    if (!room.peerId) {
      room.peerId = msg.from;
      save();
    } else if (room.peerId !== msg.from) {
      if (session.peerOnline()) {
        relay.send({ t: 'full', to: msg.from });
        return;
      }
      // Someone else took the empty seat: start them on a fresh game.
      room.peerId = msg.from;
      session.peerInst = null;
      session.peerRev = -1;
      const g = session.game;
      if (inProgress(g)) session.update(() => newGame(g.gid + 1, g.rules, firstFor(g.gid + 1, room.seed)));
      save();
    }
  } else if (room.peerId !== msg.from) {
    room.peerId = msg.from;
    save();
  }
  session.handle(msg);
}

function onSessionChange(e) {
  if (!e || !e.presence) save();
  const g = session.game;
  if (g.gid !== uiGid) {
    const fresh = uiGid !== null && uiGid !== 0 && role() === 'g';
    uiGid = g.gid;
    sel = null;
    aim = [];
    vertical = false;
    notice = fresh ? 'The host started a new game.' : '';
  }
  render();
}

// ---- boards ----------------------------------------------------------------------

function buildBoard(el, onTap) {
  el.textContent = '';
  const cells = [];
  const corner = document.createElement('div');
  corner.className = 'lab corner';
  el.appendChild(corner);
  for (let c = 0; c < N; c++) {
    const lab = document.createElement('div');
    lab.className = 'lab col';
    lab.textContent = String(c + 1);
    el.appendChild(lab);
  }
  for (let r = 0; r < N; r++) {
    const lab = document.createElement('div');
    lab.className = 'lab row';
    lab.textContent = ROWS[r];
    el.appendChild(lab);
    for (let c = 0; c < N; c++) {
      const cell = document.createElement('div');
      const i = r * N + c;
      let base = 'cell';
      if (r === 0) base += ' top';
      if (c === 0) base += ' left';
      if (r === N - 1) base += ' bottom';
      if (c === N - 1) base += ' right';
      cell.dataset.i = String(i);
      cell.dataset.base = base;
      cell.className = base;
      cell.setAttribute('role', 'gridcell');
      cell.setAttribute('aria-label', cellName(i));
      cells.push(cell);
      el.appendChild(cell);
    }
  }
  el.addEventListener('click', (event) => {
    const t = event.target.closest('.cell');
    if (t) onTap(Number(t.dataset.i));
  });
  return { el, cells, sig: [] };
}

function paint(board, i, cls, label) {
  if (board.sig[i] === cls) return;
  board.sig[i] = cls;
  const cell = board.cells[i];
  cell.className = cell.dataset.base + (cls ? ' ' + cls : '');
  cell.setAttribute('aria-label', cellName(i) + (label ? ' ' + label : ''));
}

// Classes that draw square k of a ship as part of one hull.
function hull(v, k, size) {
  let cls = v && size > 1 ? 'v' : 'h';
  if (k === 0) cls += ' a';
  if (k === size - 1) cls += ' b';
  return cls;
}

function lastVolley(log, by) {
  for (let i = log.length - 1; i >= 0; i--) if (log[i].by === by) return log[i];
  return null;
}

function paintOwn(g, d) {
  const me = role();
  const spec = d.spec;
  const occ = occupancy(g.fleet, spec);
  const incoming = d.fired[other(me)];
  const lost = d.lost[me];
  const last = d.phase === 'place' ? null : lastVolley(g.log, other(me));
  const lastSet = new Set(last ? last.cells : []);
  for (let i = 0; i < N * N; i++) {
    const id = occ.get(i);
    const cls = [];
    let label = '';
    if (id !== undefined) {
      const p = g.fleet[id];
      const k = shipCells(p, spec[id].size).indexOf(i);
      cls.push('ship', hull(p.v, k, spec[id].size));
      label = spec[id].name;
      if (d.phase === 'place' && id === sel) cls.push('sel');
      if (lost.indexOf(id) >= 0) {
        cls.push('wreck');
        label += ' sunk';
      }
    }
    if (incoming.has(i)) {
      cls.push(id !== undefined ? 'hit' : 'miss');
      label += id !== undefined ? ' hit' : ' miss';
    }
    if (lastSet.has(i)) cls.push('last');
    paint(boards.own, i, cls.join(' '), label.trim());
  }
}

function paintTarget(g, d) {
  const me = role();
  const result = new Map();
  const sunk = new Map();
  const near = new Set();
  for (const v of g.log) {
    if (v.by !== me) continue;
    v.cells.forEach((c, k) => result.set(c, v.res ? (v.res.hits[k] ? 'hit' : 'miss') : 'pend'));
    if (!v.res) continue;
    for (const s of v.res.sunk) {
      const cells = s.cells.slice().sort((a, b) => a - b);
      const vert = cells.length > 1 && cells[1] - cells[0] === N;
      cells.forEach((c, k) => sunk.set(c, hull(vert, k, cells.length)));
      if (!g.rules.touch) for (const n of border(cells)) near.add(n);
    }
  }
  const reveal = new Map();
  if (d.phase === 'over' && g.peer.fleet) {
    const spec = d.spec;
    g.peer.fleet.forEach((p, id) => {
      shipCells(p, spec[id].size).forEach((c, k) => {
        if (!sunk.has(c)) reveal.set(c, hull(p.v, k, spec[id].size));
      });
    });
  }
  const last = lastVolley(g.log, me);
  const lastSet = new Set(last ? last.cells : []);
  const aimSet = new Set(aim);
  const showCursor = kbActive && cursor >= 0 && aim.indexOf(cursor) < 0;
  for (let i = 0; i < N * N; i++) {
    const cls = [];
    let label = '';
    const r = result.get(i);
    if (sunk.has(i)) {
      cls.push('sunk', sunk.get(i));
      label = 'sunk';
    } else if (reveal.has(i)) {
      cls.push('reveal', reveal.get(i));
      if (r === 'hit') cls.push('hit');
      label = r === 'hit' ? 'hit, ship' : 'ship not found';
    } else if (r) {
      cls.push(r);
      label = r === 'pend' ? 'fired' : r;
    } else if (near.has(i)) {
      cls.push('near');
      label = 'open water';
    }
    if (aimSet.has(i)) {
      cls.push('aim');
      label += ' aimed';
    }
    if (showCursor && i === cursor) cls.push('kb');
    if (lastSet.has(i)) cls.push('last');
    paint(boards.target, i, cls.join(' '), label.trim());
  }
}

// ---- screens -----------------------------------------------------------------------

function screenName() {
  if (helpOpen) return 'help';
  if (!store.room) return view;
  const g = game();
  if (store.room.role === 'h' && !store.room.peerId) return 'lobby';
  if (store.room.role === 'g' && g.gid === 0) return 'lobby';
  return 'play';
}

function connText() {
  if (!relay || relay.up() === 0) return 'offline, reconnecting';
  if (!session.peerOnline()) return store.room.peerId ? 'opponent away' : 'waiting';
  return 'connected';
}

function render() {
  const name = screenName();
  ['home', 'join', 'lobby', 'play', 'help'].forEach((s) => {
    const el = $('#' + s);
    if (el.hidden !== (s !== name)) el.hidden = s !== name;
  });
  const menu = $('#menu-btn');
  if (menu.hidden !== !store.room) menu.hidden = !store.room;
  const bar = $('#bar');
  if (bar.hidden !== !store.room) bar.hidden = !store.room;
  setText($('#room-line'), store.room ? 'Room ' + store.room.code + ' · ' + connText() : '');

  let status = '';
  let on = false;
  let actions = [];
  if (name === 'home') status = renderHome();
  else if (name === 'join') status = renderJoin();
  else if (name === 'help') status = 'How to play';
  else if (name === 'lobby') status = renderLobby();
  else if (name === 'play') {
    const out = renderPlay();
    status = out.status;
    on = out.on;
    actions = out.actions;
  }
  setText($('#status'), status);
  toggle($('#bar'), 'on', on);
  renderActions(actions);
  document.title = (on ? '● ' : '') + 'E-ink Battleship';
  layout();
}

function renderHome() {
  return '';
}

function renderJoin() {
  let boxes = '';
  for (let k = 0; k < 4; k++) boxes += '<span class="digit">' + (joinCode[k] || '') + '</span>';
  setHTML($('#code-boxes'), boxes);
  const go = $('[data-key="join"]');
  if (go) go.disabled = joinCode.length !== 4;
  return '';
}

function rulesPicker(rules) {
  let html = '';
  for (const key of ['shots', 'fleet', 'touch']) {
    html += '<div class="seg">';
    for (const choice of RULE_CHOICES[key]) {
      const onCls = rules[key] === choice[0] ? ' class="on"' : '';
      html +=
        '<button type="button"' + onCls + ' data-rule="' + key + '" data-val="' + String(choice[0]) + '">' +
        esc(choice[1]) + '</button>';
    }
    html += '</div>';
  }
  return html;
}

function ruleFromButton(btn, rules) {
  const key = btn.dataset.rule;
  const raw = btn.dataset.val;
  const value = key === 'touch' ? raw === 'true' : raw;
  const next = Object.assign({}, rules);
  next[key] = value;
  return normalizeRules(next);
}

function renderLobby() {
  const room = store.room;
  const host = room.role === 'h';
  $('#lobby-host').hidden = !host;
  $('#lobby-guest').hidden = host;
  if (host) {
    setText($('#lobby-url'), location.host + location.pathname.replace(/index\.html$/, ''));
    setText($('#lobby-code'), room.code);
    setHTML($('#lobby-rules'), rulesPicker(game().rules));
    return relay && relay.up() ? 'Waiting for the other player' : 'Opening room…';
  }
  setText($('#guest-code'), room.code);
  const slow = Date.now() - openedAt > 12000;
  setText(
    $('#guest-note'),
    !relay || relay.up() === 0
      ? 'Connecting to the relay…'
      : slow
        ? 'No host answering yet. Check that the other device shows room ' + room.code + '.'
        : 'Looking for the host…',
  );
  return 'Joining room ' + room.code;
}

function shotsWord(n) {
  return n === 1 ? '1 shot' : n + ' shots';
}

// Shots to aim this turn. In a salvo, never ask for more than the squares still worth firing at
// (not fired at, and not open water next to a sunk ship when ships may not touch).
function myShotCount(g, d) {
  const me = role();
  if (g.rules.shots !== 'salvo') return 1;
  const open = new Set();
  for (let i = 0; i < N * N; i++) if (!d.fired[me].has(i)) open.add(i);
  if (!g.rules.touch) {
    for (const v of g.log) {
      if (v.by === me && v.res) for (const s of v.res.sunk) for (const n of border(s.cells)) open.delete(n);
    }
  }
  return Math.max(0, Math.min(d.spec.length - d.lost[me].length, open.size || N * N - d.fired[me].size));
}

function renderPlay() {
  const g = game();
  const d = info(g);
  const me = role();
  const them = other(me);
  const play = $('#play');
  toggle(play, 'place', d.phase === 'place');
  toggle(play, 'battle', d.phase !== 'place');
  $('#target-box').hidden = d.phase === 'place';

  if (!boards.own) {
    boards.own = buildBoard($('#own'), tapOwn);
    boards.target = buildBoard($('#target'), (i) => {
      kbActive = false;
      tapTarget(i);
    });
  }
  // Drop aimed squares that can no longer be fired at.
  aim = aim.filter((c) => !d.fired[me].has(c));
  if (d.phase !== 'battle') aim = [];
  paintOwn(g, d);
  if (d.phase !== 'place') paintTarget(g, d);

  const myTurn = d.phase === 'battle' && d.turn === me && !d.pending;
  if (myTurn && !wasMyTurn && navigator.vibrate) navigator.vibrate(80);
  wasMyTurn = myTurn;

  let status = '';
  let on = false;
  let actions = [];
  if (d.phase === 'place') {
    status = !g.ready ? 'Place your fleet' : 'Waiting for the other fleet';
    if (!g.ready) {
      actions = [
        { act: 'turn', label: 'Turn' },
        { act: 'shuffle', label: 'Shuffle' },
        { act: 'clear', label: 'Clear' },
        { act: 'ready', label: 'Ready', primary: true, disabled: !readyToLock(g) },
      ];
    }
    renderPlaceSide(g, d);
  } else {
    if (d.phase === 'battle') {
      const last = g.log[g.log.length - 1];
      if (d.pending && last && last.by === me) status = 'Firing…';
      else if (d.turn === me) {
        on = true;
        status = g.rules.shots === 'salvo' ? 'Your turn: ' + shotsWord(myShotCount(g, d)) : 'Your turn: fire!';
      } else status = 'Opponent’s turn';
      actions = fireActions(g, d, myTurn);
    } else {
      on = d.winner === me;
      if (g.resign) status = g.resign === me ? 'You resigned' : 'Opponent resigned: you win';
      else status = d.winner === me ? 'You won!' : 'You lost';
      actions = [
        g.again
          ? { act: 'again', label: 'Waiting for opponent…', disabled: true }
          : { act: 'again', label: g.peer.again ? 'Accept rematch' : 'Play again', primary: true },
      ];
      if (me === 'h') actions.push({ act: 'rules', label: 'Change rules' });
      actions.push({ act: 'leave', label: 'Leave' });
    }
    renderBattleSide(g, d, me, them);
  }
  return { status, on, actions };
}

function fireActions(g, d, myTurn) {
  if (g.rules.shots === 'salvo') {
    const want = myShotCount(g, d);
    return [
      { act: 'unaim', label: 'Clear aim', disabled: aim.length === 0 },
      {
        act: 'fire',
        label: aim.length === want ? 'Fire ' + shotsWord(want) : 'Aimed ' + aim.length + ' of ' + want,
        primary: true,
        disabled: !myTurn || aim.length !== want,
      },
    ];
  }
  return [
    {
      act: 'fire',
      label: aim.length ? 'Fire at ' + cellName(aim[0]) : 'Fire',
      primary: true,
      disabled: !myTurn || aim.length !== 1,
    },
  ];
}

function renderPlaceSide(g, d) {
  const spec = d.spec;
  let tray = '';
  if (!g.ready) {
    tray += '<div class="tray">';
    for (const s of spec) {
      const placed = Boolean(g.fleet[s.id]);
      const cls = (s.id === sel ? 'on ' : '') + (placed ? 'placed' : '');
      let boxes = '';
      for (let k = 0; k < s.size; k++) boxes += '<i></i>';
      tray +=
        '<button type="button" class="chip ' + cls + '" data-ship="' + s.id + '">' +
        '<span class="sil">' + boxes + '</span><span class="nm">' + esc(s.name) + (placed ? ' ✓' : '') + '</span></button>';
    }
    tray += '</div>';
  }
  setHTML($('#tray'), tray);
  setHTML($('#fleets'), '');
  setHTML($('#report'), '<p class="rules-line">' + esc(rulesSummary(g.rules)) + '</p>');
  let text = notice;
  if (!text) {
    if (g.ready) text = g.peer.ready ? 'Both fleets ready.' : 'Your fleet is locked in. The other player is still placing ships.';
    else if (sel !== null) {
      const placed = Boolean(g.fleet[sel]);
      text = placed
        ? 'Tap a square to move the ' + spec[sel].name + ', or tap it again to turn it.'
        : 'Tap a square for the ' + spec[sel].name + ' (' + (vertical ? 'runs down' : 'runs right') + ').';
    } else if (readyToLock(g)) text = 'Fleet placed. Tap a ship to move it, or Ready to start.';
    else text = 'Tap a square to place the next ship, or Shuffle.';
  }
  setText($('#notice'), text);
  setText($('#own-note'), g.ready ? 'locked' : vertical ? 'placing down' : 'placing across');
  setText($('#target-note'), '');
}

function volleyText(v, spec, mine) {
  // Name the squares for one or two shots; a salvo's squares are framed on the board instead.
  const where = v.cells.length <= 2 ? v.cells.map(cellName).join(' ') : v.cells.length + ' shots';
  if (!v.res) return (mine ? 'You fired: ' : 'They fired: ') + where;
  const hits = v.res.hits.reduce((a, b) => a + b, 0);
  let out = (mine ? 'You: ' : 'They: ') + where + ', ';
  if (v.cells.length === 1) out += hits ? 'HIT' : 'miss';
  else out += hits === 0 ? 'all missed' : hits + (hits === 1 ? ' hit' : ' hits');
  const names = [];
  for (const s of v.res.sunk) {
    const name = spec[s.id].name;
    const seen = names.find((n) => n.name === name);
    if (seen) seen.n++;
    else names.push({ name, n: 1 });
  }
  if (names.length) {
    const list = names.map((n) => (n.n > 1 ? n.n + ' ' + n.name + 's' : (mine ? 'the ' : 'your ') + n.name));
    out += mine ? '. Sank ' + list.join(' and ') + '!' : '. Sank ' + list.join(' and ');
  }
  return out;
}

function fleetHTML(spec, lostIds, title) {
  // Group identical ships so the ten-ship fleet stays compact.
  const groups = [];
  for (const s of spec) {
    let grp = groups.find((x) => x.name === s.name);
    if (!grp) {
      grp = { name: s.name, size: s.size, total: 0, sunk: 0 };
      groups.push(grp);
    }
    grp.total++;
    if (lostIds.indexOf(s.id) >= 0) grp.sunk++;
  }
  const afloat = spec.length - lostIds.length;
  let html = '<h4>' + esc(title) + ': ' + afloat + ' of ' + spec.length + ' afloat</h4><div class="fleet">';
  for (const grp of groups) {
    const gone = grp.sunk === grp.total;
    let boxes = '';
    for (let k = 0; k < grp.size; k++) boxes += '<i></i>';
    const count = grp.total > 1 ? ' ' + (grp.total - grp.sunk) + '/' + grp.total : '';
    html +=
      '<div class="ship-row' + (gone ? ' gone' : '') + '"><span class="sil">' + boxes + '</span>' +
      '<span class="nm">' + esc(grp.name) + count + '</span></div>';
  }
  return html + '</div>';
}

function renderBattleSide(g, d, me, them) {
  const spec = d.spec;
  setHTML($('#tray'), '');
  let report = '';
  if (d.phase === 'over') {
    const shots = d.fired[me].size;
    const pct = shots ? Math.round((100 * d.hits[me]) / shots) : 0;
    report += '<p><b>You:</b> ' + shots + ' shots, ' + d.hits[me] + ' hits (' + pct + '%)</p>';
    const theirShots = d.fired[them].size;
    report += '<p><b>Them:</b> ' + theirShots + ' shots, ' + d.hits[them] + ' hits</p>';
    if (g.peer.again && !g.again) report += '<p><b>The other player wants a rematch.</b></p>';
  } else {
    const mine = lastVolley(g.log, me);
    const theirs = lastVolley(g.log, them);
    if (mine) report += '<p>' + esc(volleyText(mine, spec, true)) + '</p>';
    if (theirs) report += '<p>' + esc(volleyText(theirs, spec, false)) + '</p>';
    if (!mine && !theirs) report += '<p>' + (d.turn === me ? 'You fire first.' : 'They fire first.') + '</p>';
  }
  setHTML($('#report'), report);
  setHTML($('#fleets'), fleetHTML(spec, d.lost[them], 'Enemy fleet'));

  let text = notice;
  if (!text && d.phase === 'battle') {
    const want = myShotCount(g, d);
    if (d.turn === me && !d.pending) {
      if (g.rules.shots === 'salvo') text = 'Tap ' + want + ' squares in Enemy waters, then Fire.';
      else text = store.settings.oneTap ? 'Tap a square in Enemy waters to fire.' : 'Tap a square to aim, tap it again to fire.';
    } else if (!session.peerOnline()) text = 'The other player is away. The game carries on when they are back.';
    else text = g.rules.shots === 'streak' ? 'A hit earns another shot.' : 'You can aim while you wait.';
  }
  setText($('#notice'), text);
  setText($('#target-note'), d.phase === 'over' && g.peer.fleet ? 'fleet revealed' : '');
  const theirHits = d.hits[them];
  setText($('#own-note'), theirHits ? theirHits + ' hit' + (theirHits === 1 ? '' : 's') + ' taken' : '');
}

function renderActions(actions) {
  let html = '';
  for (const a of actions) {
    html +=
      '<button type="button" data-act="' + a.act + '"' + (a.primary ? ' class="primary"' : '') +
      (a.disabled ? ' disabled' : '') + '>' + esc(a.label) + '</button>';
  }
  const nav = $('#actions');
  setHTML(nav, html);
  if (nav.hidden !== (actions.length === 0)) nav.hidden = actions.length === 0;
  [1, 2, 3, 4].forEach((n) => toggle(nav, 'n' + n, n === actions.length));
}

// ---- layout ----------------------------------------------------------------------

function layout() {
  const app = $('#app');
  const W = window.innerWidth;
  const H = window.innerHeight;
  document.documentElement.style.setProperty('--app-h', H + 'px');
  const landscape = W > H * 1.1;
  toggle(app, 'landscape', landscape);
  toggle(app, 'portrait', !landscape);
  const play = $('#play');
  if (play.hidden) return;

  const placing = play.classList.contains('place');
  const pad = 8;
  const gap = 8;
  const frame = 6;
  const cap = 30;
  const availW = W - 2 * pad;
  const availH = H - $('#bar').offsetHeight - ($('#actions').hidden ? 0 : $('#actions').offsetHeight) - 2 * pad - 2 * gap;
  let big;
  let small;
  let wide = false;
  if (placing) {
    if (landscape) big = Math.min((availH - cap - frame) / K, (availW - gap - 300 - frame) / K);
    else big = Math.min((availW - frame) / K, (availH - cap - frame - gap - contentHeight($('#side'))) / K);
    small = big;
  } else if (landscape) {
    const tall = (availH - cap - frame) / K;
    const side = 250;
    const both = (availW - 2 * gap - 2 * frame - side) / (2 * K);
    if (both >= tall * 0.85) {
      wide = true; // two equal boards and the info column beside them
      big = Math.min(tall, both);
      small = big;
    } else {
      big = Math.min(tall, (availW - gap - 2 * frame - Math.max(side, 0)) / (K * 1.6));
      small = Math.min(big * 0.6, (availH - cap - frame - gap - 190) / K);
    }
  } else {
    big = Math.min((availW - frame) / K, (availH - 2 * cap - 2 * frame - gap) / (K * 1.55));
    small = Math.min(big * 0.55, (availW - gap - frame - 230) / K);
  }
  big = Math.max(18, Math.min(72, Math.floor(big)));
  small = Math.max(15, Math.min(72, Math.floor(small)));
  toggle(app, 'wide', wide);
  setVar($('#target'), big);
  setVar($('#own'), placing ? big : small);
  toggle($('#own'), 'small', !placing && small < 32);
  toggle($('#target'), 'small', big < 32);
}

// Height of an element's content, not of the grid cell it is stretched to fill.
function contentHeight(el) {
  let h = 0;
  let n = 0;
  for (const child of Array.prototype.slice.call(el.children)) {
    if (child.offsetHeight) {
      h += child.offsetHeight;
      n++;
    }
  }
  return h + Math.max(0, n - 1) * 10;
}

function setVar(el, px) {
  const v = px + 'px';
  if (el.style.getPropertyValue('--c') === v) return;
  el.style.setProperty('--c', v);
  el.style.setProperty('--lf', Math.max(13, Math.round(px * 0.42)) + 'px');
  el.style.setProperty('--lw', Math.max(20, Math.round(px * 0.7)) + 'px');
}

// ---- placing ---------------------------------------------------------------------

function firstUnplaced(g, spec) {
  const s = spec.find((x) => !g.fleet[x.id]);
  return s ? s.id : null;
}

function tapOwn(i) {
  if (!session) return;
  const g = session.game;
  const d = info(g);
  if (d.phase !== 'place' || g.ready) return;
  const spec = d.spec;
  const at = occupancy(g.fleet, spec).get(i);
  notice = '';
  if (at !== undefined) {
    if (at === sel) turnShip();
    else {
      sel = at;
      render();
    }
    return;
  }
  if (sel === null) sel = firstUnplaced(g, spec);
  if (sel === null) {
    notice = 'All ships are placed. Tap one to move it.';
    render();
    return;
  }
  const id = sel;
  const v = g.fleet[id] ? g.fleet[id].v : vertical;
  const p = fit(Math.floor(i / N), i % N, v, spec[id].size);
  const why = problem(g.fleet, spec, g.rules, id, p);
  if (why) {
    notice = why === 'touch' ? 'Ships may not touch in this game. Try another square.' : 'That would overlap another ship.';
    render();
    return;
  }
  const wasPlaced = Boolean(g.fleet[id]);
  session.update((gg) => {
    gg.fleet[id] = p;
  }, true);
  sel = wasPlaced ? null : firstUnplaced(session.game, spec);
  render();
}

function turnShip() {
  const g = session.game;
  const spec = fleetSpec(g.rules);
  notice = '';
  if (sel === null || !g.fleet[sel]) {
    vertical = !vertical;
    render();
    return;
  }
  const id = sel;
  const p = g.fleet[id];
  // Turn about the bow; if that's blocked, try sliding along the new direction.
  const size = spec[id].size;
  const tries = [];
  for (let k = 0; k < size; k++) {
    tries.push(p.v ? fit(p.r, p.c - k, false, size) : fit(p.r - k, p.c, true, size));
  }
  const ok = tries.find((q) => q.r >= 0 && q.c >= 0 && !problem(g.fleet, spec, g.rules, id, q));
  if (!ok) {
    notice = 'No room to turn the ' + spec[id].name + ' here. Move it first.';
    render();
    return;
  }
  vertical = ok.v;
  session.update((gg) => {
    gg.fleet[id] = ok;
  }, true);
  render();
}

// ---- firing ----------------------------------------------------------------------

function tapTarget(i) {
  if (!session) return;
  const g = session.game;
  const d = info(g);
  const me = role();
  if (d.phase !== 'battle') return;
  notice = '';
  cursor = i;
  if (d.fired[me].has(i)) {
    notice = cellName(i) + ' has already been fired at.';
    render();
    return;
  }
  const myTurn = d.turn === me && !d.pending;
  if (g.rules.shots === 'salvo') {
    const want = myShotCount(g, d);
    const at = aim.indexOf(i);
    if (at >= 0) aim.splice(at, 1);
    else if (aim.length < want) aim.push(i);
    else notice = 'All ' + want + ' shots are aimed. Tap one to take it back.';
    render();
    return;
  }
  if (myTurn && (store.settings.oneTap || (aim.length === 1 && aim[0] === i))) {
    aim = [i];
    fireAim();
    return;
  }
  aim = [i];
  if (!myTurn) notice = 'Aimed at ' + cellName(i) + '. Fire when it is your turn.';
  render();
}

function fireAim() {
  if (!session || !aim.length) return;
  const cells = aim.slice();
  const me = role();
  const ok = session.update((g) => (fire(g, me, cells) ? undefined : false));
  if (ok) {
    aim = [];
    notice = '';
  }
  render();
}

function onKey(event) {
  if (!$('#modal').hidden) {
    if (event.key === 'Escape') closeModal(null);
    return;
  }
  const name = screenName();
  if (name === 'join') {
    if (/^[0-9]$/.test(event.key)) pressKey(event.key);
    else if (event.key === 'Backspace') pressKey('del');
    else if (event.key === 'Enter') pressKey('join');
    return;
  }
  if (name !== 'play' || !session) return;
  const d = info(session.game);
  if (d.phase !== 'battle') return;
  const moves = { ArrowUp: -N, ArrowDown: N, ArrowLeft: -1, ArrowRight: 1 };
  if (moves[event.key] !== undefined) {
    event.preventDefault();
    kbActive = true;
    let c = cursor < 0 ? 0 : cursor;
    const step = moves[event.key];
    const next = c + step;
    if (Math.abs(step) === 1 && Math.floor(next / N) !== Math.floor(c / N)) return;
    if (next < 0 || next >= N * N) return;
    c = next;
    cursor = c;
    if (session.game.rules.shots !== 'salvo') aim = d.fired[role()].has(c) ? [] : [c];
    render();
  } else if (event.key === ' ' && session.game.rules.shots === 'salvo' && cursor >= 0) {
    event.preventDefault();
    tapTarget(cursor);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (!actionDisabled('fire')) fireAim();
  }
}

function actionDisabled(act) {
  const b = $('#actions [data-act="' + act + '"]');
  return !b || b.disabled;
}

// ---- actions ---------------------------------------------------------------------

async function onAction(act) {
  if (!session) return;
  const g = session.game;
  const me = role();
  if (act === 'turn') turnShip();
  else if (act === 'shuffle') {
    const spec = fleetSpec(g.rules);
    session.update((gg) => {
      gg.fleet = randomFleet(spec, gg.rules);
    }, true);
    sel = null;
    notice = '';
    render();
  } else if (act === 'clear') {
    session.update((gg) => {
      gg.fleet = gg.fleet.map(() => null);
    }, true);
    sel = null;
    notice = '';
    render();
  } else if (act === 'ready') {
    if (!readyToLock(g)) return;
    sel = null;
    notice = '';
    session.update((gg) => {
      gg.ready = true;
    });
  } else if (act === 'fire') fireAim();
  else if (act === 'unaim') {
    aim = [];
    render();
  } else if (act === 'again') {
    if (g.again) return;
    session.update((gg) => {
      gg.again = true;
    });
  } else if (act === 'rules') changeRules();
  else if (act === 'leave') confirmLeave();
}

async function changeRules() {
  let rules = Object.assign({}, session.game.rules);
  const pick = await openModal({
    title: 'New game',
    body: '<div id="modal-rules">' + rulesPicker(rules) + '</div>' +
      (info(session.game).phase === 'over' ? '' : '<p class="small">This ends the current game for both players.</p>'),
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'Start new game', value: 'go', primary: true },
    ],
    onClick: (btn) => {
      if (!btn.dataset.rule) return false;
      rules = ruleFromButton(btn, rules);
      setHTML($('#modal-rules'), rulesPicker(rules));
      return true;
    },
  });
  if (pick !== 'go' || !session) return;
  store.rules = rules;
  const g = session.game;
  const seed = store.room.seed;
  session.update(() => newGame(g.gid + 1, rules, firstFor(g.gid + 1, seed)));
}

async function confirmLeave() {
  const g = game();
  const busy = g && info(g).phase === 'battle';
  const ok = await openModal({
    title: 'Leave room ' + store.room.code + '?',
    body: busy ? '<p>The game is not finished. Leaving ends it.</p>' : '<p>You can host or join another game after.</p>',
    buttons: [
      { label: 'Stay', value: false },
      { label: 'Leave', value: true, primary: true },
    ],
  });
  if (ok) leaveRoom();
}

async function resign() {
  const ok = await openModal({
    title: 'Resign this game?',
    body: '<p>The other player wins and both fleets are shown.</p>',
    buttons: [
      { label: 'Keep playing', value: false },
      { label: 'Resign', value: true, primary: true },
    ],
  });
  if (ok && session) {
    const me = role();
    session.update((g) => {
      if (g.resign) return false;
      g.resign = me;
      return undefined;
    });
  }
}

async function openMenu() {
  if (!session) return;
  const d = info(session.game);
  const host = role() === 'h';
  const items = [['help', 'How to play']];
  if (host && screenName() === 'play') items.push(['rules', 'New game / rules']);
  if (d.phase === 'battle') items.push(['resign', 'Resign']);
  if (session.game.rules.shots !== 'salvo') {
    items.push(['onetap', 'Firing: ' + (store.settings.oneTap ? 'one tap' : 'aim, then fire')]);
  }
  items.push(['flash', 'Clear ghosting']);
  items.push(['leave', 'Leave room']);
  const body =
    '<div class="menu-list">' +
    items.map((it) => '<button type="button" data-value="' + it[0] + '">' + esc(it[1]) + '</button>').join('') +
    '</div>';
  const pick = await openModal({ title: 'Menu', body, buttons: [{ label: 'Close', value: null }] });
  if (pick === 'help') {
    helpOpen = true;
    render();
  } else if (pick === 'rules') changeRules();
  else if (pick === 'resign') resign();
  else if (pick === 'onetap') {
    store.settings.oneTap = !store.settings.oneTap;
    save();
    render();
  } else if (pick === 'flash') flashScreen();
  else if (pick === 'leave') confirmLeave();
}

// ---- join keypad -------------------------------------------------------------------

function buildKeypad() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'join'];
  $('#keypad').innerHTML = keys
    .map((k) => {
      const label = k === 'del' ? 'Delete' : k === 'join' ? 'Join' : k;
      return '<button type="button" data-key="' + k + '"' + (k === 'join' ? ' class="primary"' : '') + '>' + label + '</button>';
    })
    .join('');
}

function pressKey(k) {
  if (k === 'del') joinCode = joinCode.slice(0, -1);
  else if (k === 'join') {
    if (joinCode.length === 4) {
      const code = joinCode;
      joinCode = '';
      joinGame(code);
      return;
    }
  } else if (joinCode.length < 4) joinCode += k;
  render();
}

// ---- modal -----------------------------------------------------------------------

let modalDone = null;
let modalClick = null;

function openModal(opts) {
  if (modalDone) closeModal(null);
  const modal = $('#modal');
  setText($('#modal-title'), opts.title);
  $('.modal-body', modal).innerHTML = opts.body || '';
  $('.modal-buttons', modal).innerHTML = (opts.buttons || [])
    .map(
      (b, k) =>
        '<button type="button" data-btn="' + k + '"' + (b.primary ? ' class="primary"' : '') + '>' + esc(b.label) + '</button>',
    )
    .join('');
  modal.hidden = false;
  modalClick = opts.onClick || null;
  return new Promise((resolve) => {
    modalDone = (value) => resolve(value);
    modal._buttons = opts.buttons || [];
  });
}

function closeModal(value) {
  const modal = $('#modal');
  modal.hidden = true;
  const done = modalDone;
  modalDone = null;
  modalClick = null;
  if (done) done(value);
}

function onModalClick(event) {
  const btn = event.target.closest('button');
  if (!btn) return;
  if (modalClick && modalClick(btn)) return;
  if (btn.dataset.btn !== undefined) {
    const b = $('#modal')._buttons[Number(btn.dataset.btn)];
    closeModal(b ? b.value : null);
  } else if (btn.dataset.value !== undefined) closeModal(btn.dataset.value);
}

// ---- e-ink helpers ---------------------------------------------------------------

// Full-screen black then white: clears ghosting on e-ink panels.
function flashScreen() {
  const flash = $('#flash');
  flash.className = '';
  flash.hidden = false;
  setTimeout(() => {
    flash.className = 'white';
    setTimeout(() => {
      flash.hidden = true;
    }, 250);
  }, 250);
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && store.room) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch (err) {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}

// ---- start -----------------------------------------------------------------------

function onGo(go) {
  if (go === 'host') hostGame();
  else if (go === 'join') {
    view = 'join';
    joinCode = '';
    render();
  } else if (go === 'home') {
    view = 'home';
    render();
  } else if (go === 'help') {
    helpOpen = true;
    render();
  } else if (go === 'back') {
    helpOpen = false;
    render();
  } else if (go === 'leave') leaveRoom();
}

function init() {
  buildKeypad();
  document.addEventListener('click', (event) => {
    const t = event.target.closest('button');
    if (!t || t.closest('#modal')) return;
    if (t.dataset.go) onGo(t.dataset.go);
    else if (t.dataset.act) onAction(t.dataset.act);
    else if (t.dataset.key) pressKey(t.dataset.key);
    else if (t.dataset.ship !== undefined && session) {
      sel = Number(t.dataset.ship) === sel ? null : Number(t.dataset.ship);
      notice = '';
      render();
    } else if (t.dataset.rule && session && role() === 'h' && screenName() === 'lobby') {
      const rules = ruleFromButton(t, session.game.rules);
      store.rules = rules;
      session.update((g) => newGame(g.gid, rules, g.first));
    } else if (t.id === 'menu-btn') openMenu();
  });
  $('#modal').addEventListener('click', onModalClick);
  document.addEventListener('keydown', onKey);

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 120);
  });
  const wake = () => {
    if (relay) relay.wake();
    if (session) {
      session.tick();
      session.push();
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      wake();
      requestWakeLock();
      render();
    }
  });
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);

  const join = (params.get('join') || '').replace(/\D/g, '');
  if (store.room) {
    if (join && join !== store.room.code && store.room.role === 'g') joinGame(join.slice(0, 4));
    else openRoom();
  } else if (join.length === 4) joinGame(join);
  else render();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
