// A minimal MQTT 3.1.1 client over WebSocket: connect, subscribe, and QoS 0 publish.
// Small and dependency-free so it runs in the older WebViews e-ink tablets ship with
// (the mqtt.js bundle needs a newer JavaScript engine than some of them have).

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function utf8(s) {
  const b = encoder.encode(s);
  const out = [b.length >> 8, b.length & 255];
  for (let i = 0; i < b.length; i++) out.push(b[i]);
  return out;
}

function packet(type, flags, body) {
  const head = [(type << 4) | flags];
  let x = body.length;
  do {
    let digit = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) digit |= 128;
    head.push(digit);
  } while (x > 0);
  const out = new Uint8Array(head.length + body.length);
  out.set(head, 0);
  out.set(body, head.length);
  return out;
}

const CONNECT = 1;
const CONNACK = 2;
const PUBLISH = 3;
const PUBACK = 4;
const SUBSCRIBE = 8;
const SUBACK = 9;
const PINGREQ = 12;
const PINGRESP = 13;
const DISCONNECT = 14;

export class MqttClient {
  // opts: { url, clientId, user, pass, keepalive (s), onMessage(topic, text), onClose(reason) }
  constructor(opts) {
    this.opts = opts;
    this.keepalive = opts.keepalive || 20;
    this.ws = null;
    this.connected = false;
    this.closed = false;
    this.buf = new Uint8Array(0);
    this.nextId = 1;
    this.waiting = new Map();
    this.lastRx = 0;
    this.timer = null;
  }

  connect(timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (reason) => {
        if (settled) return;
        settled = true;
        this.close(reason);
        reject(new Error(reason));
      };
      const timer = setTimeout(() => fail('timeout'), timeoutMs || 8000);
      this.onConnack = (ok) => {
        clearTimeout(timer);
        if (!ok) return fail('refused');
        settled = true;
        this.connected = true;
        this.lastRx = Date.now();
        this.timer = setInterval(() => this.heartbeat(), (this.keepalive * 1000) / 2);
        resolve(this);
      };
      let ws;
      try {
        ws = new WebSocket(this.opts.url, ['mqtt']);
      } catch (err) {
        clearTimeout(timer);
        fail('socket');
        return;
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        const ka = this.keepalive;
        const o = this.opts;
        let flags = 0x02; // clean session
        if (o.user) flags |= 0x80;
        if (o.user && o.pass) flags |= 0x40;
        let body = utf8('MQTT').concat([4, flags, ka >> 8, ka & 255], utf8(o.clientId));
        if (o.user) body = body.concat(utf8(o.user));
        if (o.user && o.pass) body = body.concat(utf8(o.pass));
        this.raw(packet(CONNECT, 0, body));
      };
      ws.onmessage = (event) => this.receive(new Uint8Array(event.data));
      ws.onerror = () => {
        if (!settled) {
          clearTimeout(timer);
          fail('error');
        }
      };
      ws.onclose = () => {
        if (!settled) {
          clearTimeout(timer);
          fail('closed');
        } else {
          this.close('closed');
        }
      };
    });
  }

  raw(bytes) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(bytes);
  }

  heartbeat() {
    if (Date.now() - this.lastRx > this.keepalive * 1500) {
      this.close('stale');
      return;
    }
    this.raw(packet(PINGREQ, 0, []));
  }

  // Close if nothing has come in for `ms`: after the tablet sleeps, sockets can die silently.
  checkAlive(ms) {
    if (this.connected && Date.now() - this.lastRx > ms) this.close('stale');
    else this.raw(packet(PINGREQ, 0, []));
  }

  receive(chunk) {
    this.lastRx = Date.now();
    const joined = new Uint8Array(this.buf.length + chunk.length);
    joined.set(this.buf, 0);
    joined.set(chunk, this.buf.length);
    this.buf = joined;
    for (;;) {
      if (this.buf.length < 2) return;
      let len = 0;
      let mult = 1;
      let i = 1;
      let digit;
      do {
        if (i >= this.buf.length) return;
        digit = this.buf[i++];
        len += (digit & 127) * mult;
        mult *= 128;
      } while (digit & 128);
      if (this.buf.length < i + len) return;
      const type = this.buf[0] >> 4;
      const flags = this.buf[0] & 15;
      const body = this.buf.subarray(i, i + len);
      this.buf = this.buf.slice(i + len);
      this.dispatch(type, flags, body);
    }
  }

  dispatch(type, flags, body) {
    if (type === CONNACK) {
      if (this.onConnack) this.onConnack(body[1] === 0);
      this.onConnack = null;
    } else if (type === SUBACK) {
      const id = (body[0] << 8) | body[1];
      const done = this.waiting.get(id);
      this.waiting.delete(id);
      if (done) done(body[2] !== 0x80);
    } else if (type === PUBLISH) {
      const qos = (flags >> 1) & 3;
      const tl = (body[0] << 8) | body[1];
      const topic = decoder.decode(body.subarray(2, 2 + tl));
      let p = 2 + tl;
      if (qos > 0) {
        const id = [body[p], body[p + 1]];
        p += 2;
        if (qos === 1) this.raw(packet(PUBACK, 0, id));
      }
      const text = decoder.decode(body.subarray(p));
      if (this.opts.onMessage) this.opts.onMessage(topic, text);
    }
    // PINGRESP and anything else: lastRx is already updated.
  }

  subscribe(topic) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++ & 0xffff || 1;
      this.waiting.set(id, (ok) => (ok ? resolve() : reject(new Error('subscribe refused'))));
      this.raw(packet(SUBSCRIBE, 2, [id >> 8, id & 255].concat(utf8(topic), [0])));
    });
  }

  publish(topic, text) {
    if (!this.connected) return false;
    const payload = encoder.encode(text);
    const body = new Uint8Array(2 + encoder.encode(topic).length + payload.length);
    const t = utf8(topic);
    body.set(t, 0);
    body.set(payload, t.length);
    this.raw(packet(PUBLISH, 0, body));
    return true;
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    const wasConnected = this.connected;
    this.connected = false;
    clearInterval(this.timer);
    if (this.ws) {
      try {
        if (this.ws.readyState === 1) this.ws.send(packet(DISCONNECT, 0, []));
        this.ws.close();
      } catch (err) {
        // already closing
      }
      this.ws.onclose = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
    }
    if (wasConnected && this.opts.onClose) this.opts.onClose(reason || 'closed');
  }
}
