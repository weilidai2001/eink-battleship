// Keeps two players' games in step over an unreliable relay.
//
// Every local change bumps `rev` and sends the full public state. A heartbeat every few seconds
// carries `rev` and `seen` (the other side's last rev we applied); whoever sees that the other
// is behind sends their state again. Messages may be lost, repeated or arrive twice (we publish
// through two brokers) and the game still converges. No DOM and no timers here: the app calls
// tick() on an interval, which keeps this testable in Node.

import { applyPeer, hostAdvance, publicState } from './match.js';

export const PEER_TIMEOUT = 10000;

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

export class Session {
  constructor(opts) {
    this.role = opts.role; // 'h' | 'g'
    this.seed = opts.seed || 0;
    this.game = opts.game;
    this.rev = opts.rev || 0;
    this.send = opts.send;
    this.onChange = opts.onChange || function () {};
    this.now = opts.now || Date.now;
    this.inst = randomId(); // changes on every page load
    this.peerInst = null;
    this.peerRev = -1;
    this.lastSeen = 0;
    this.lastPush = -Infinity;
  }

  peerOnline() {
    return this.lastSeen > 0 && this.now() - this.lastSeen < PEER_TIMEOUT;
  }

  stateMessage() {
    return Object.assign({ t: 'st', inst: this.inst, rev: this.rev, seen: this.peerRev }, publicState(this.game, this.role));
  }

  push() {
    this.lastPush = this.now();
    this.send(this.stateMessage());
  }

  tick() {
    this.send({ t: 'hb', inst: this.inst, rev: this.rev, seen: this.peerRev });
  }

  commit() {
    if (this.role === 'h') this.game = hostAdvance(this.game, this.seed);
    this.rev++;
    this.push();
    this.onChange({ public: true });
  }

  // A local change. `fn` mutates the game and returns false if nothing changed.
  // With quiet, the change is private (like moving a ship) and nothing is sent.
  update(fn, quiet) {
    const result = fn(this.game);
    if (result === false) return false;
    if (result && typeof result === 'object' && result.gid) this.game = result;
    if (quiet) this.onChange({ public: false });
    else this.commit();
    return true;
  }

  handle(msg) {
    if (!msg || (msg.t !== 'st' && msg.t !== 'hb')) return;
    this.lastSeen = this.now();
    if (msg.inst !== this.peerInst) {
      this.peerInst = msg.inst;
      this.peerRev = -1;
    }
    let changed = false;
    if (msg.t === 'st' && typeof msg.rev === 'number' && msg.rev > this.peerRev) {
      this.peerRev = msg.rev;
      const r = applyPeer(this.game, this.role, msg);
      this.game = r.game;
      changed = r.changed;
    }
    if (changed) {
      this.commit();
    } else if (msg.seen !== this.rev && this.now() - this.lastPush > 400) {
      this.push();
    } else {
      this.onChange({ public: false, presence: true });
    }
  }
}
