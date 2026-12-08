// Room transport: both players meet on public MQTT brokers over secure WebSockets, so the game
// stays a static page with no server of its own. Same design as the tank-wars LAN mode (room
// code, host-to-guest and guest-to-host topics, heartbeats) with two changes for reliability:
// we connect to every broker at once and publish to all of them, so the players always share at
// least one even if a network blocks some (many office networks allow only port 443), and each
// broker reconnects on its own.

import { MqttClient } from './mqtt.js';

export const BROKERS = [
  { url: 'wss://public.cloud.shiftr.io', user: 'public', pass: 'public' }, // port 443
  { url: 'wss://broker.emqx.io:8084/mqtt' },
  { url: 'wss://broker.hivemq.com:8884/mqtt' },
];
const PREFIX = 'eink-battleship/v1';

export function topics(code, role) {
  const h2g = PREFIX + '/' + code + '/h2g';
  const g2h = PREFIX + '/' + code + '/g2h';
  return role === 'h' ? { sub: g2h, pub: h2g } : { sub: h2g, pub: g2h };
}

export class Relay {
  // opts: { code, role, id, onMessage(msg), onStatus(upCount) }
  constructor(opts) {
    this.opts = opts;
    this.t = topics(opts.code, opts.role);
    this.links = BROKERS.map((b) => ({ broker: b, client: null, up: false, wait: 1000, timer: null }));
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this.links.forEach((link) => this.connect(link));
  }

  up() {
    return this.links.filter((l) => l.up).length;
  }

  status() {
    if (this.opts.onStatus) this.opts.onStatus(this.up());
  }

  connect(link) {
    if (this.stopped || link.client) return;
    clearTimeout(link.timer);
    const client = new MqttClient({
      url: link.broker.url,
      user: link.broker.user,
      pass: link.broker.pass,
      clientId: this.opts.id + '-' + Math.random().toString(36).slice(2, 6),
      keepalive: 20,
      onMessage: (topic, text) => {
        let msg;
        try {
          msg = JSON.parse(text);
        } catch (err) {
          return;
        }
        if (msg && typeof msg === 'object' && msg.from !== this.opts.id) this.opts.onMessage(msg);
      },
      onClose: () => this.dropped(link, client),
    });
    link.client = client;
    client
      .connect(8000)
      .then(() => client.subscribe(this.t.sub))
      .then(() => {
        if (link.client !== client) return;
        link.up = true;
        link.wait = 1000;
        this.status();
        if (this.opts.onUp) this.opts.onUp();
      })
      .catch(() => this.dropped(link, client));
  }

  dropped(link, client) {
    if (link.client !== client) return;
    link.client = null;
    client.close('dropped');
    const wasUp = link.up;
    link.up = false;
    if (wasUp) this.status();
    if (this.stopped) return;
    link.timer = setTimeout(() => this.connect(link), link.wait);
    link.wait = Math.min(link.wait * 2, 15000);
  }

  // Reconnect at once (page shown again, network back): drop sockets that went quiet.
  wake() {
    if (this.stopped) return;
    this.links.forEach((link) => {
      if (link.client && link.up) link.client.checkAlive(25000);
      else if (!link.client) {
        link.wait = 1000;
        this.connect(link);
      }
    });
  }

  send(msg) {
    const text = JSON.stringify(Object.assign({}, msg, { from: this.opts.id }));
    let sent = 0;
    this.links.forEach((link) => {
      if (link.up && link.client.publish(this.t.pub, text)) sent++;
    });
    return sent > 0;
  }

  stop() {
    this.stopped = true;
    this.links.forEach((link) => {
      clearTimeout(link.timer);
      if (link.client) {
        const c = link.client;
        link.client = null;
        link.up = false;
        c.close('stopped');
      }
    });
  }
}
