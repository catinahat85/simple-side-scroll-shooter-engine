/** Small browser stand-ins, so the engine modules run under Node. */
export function target() {
  const map = {};
  return {
    addEventListener: (t, f) => { (map[t] ??= []).push(f); },
    removeEventListener: (t, f) => { map[t] = (map[t] || []).filter((x) => x !== f); },
    fire: (t, e = {}) => (map[t] || []).slice().forEach((f) => f(e)),
    count: () => Object.values(map).flat().length,
  };
}

export const ctx = () => {
  const calls = { save: 0, restore: 0 };
  return new Proxy({ calls }, {
    get: (t, k) => (k in t ? t[k] : () => { if (k in calls) calls[k]++; }),
  });
};

export const canvas = () => {
  const c = ctx();
  return { getContext: () => c, style: {}, width: 512, height: 448 };
};

export function installDom() {
  globalThis.window = target();
  globalThis.document = Object.assign(target(), { hidden: false, createElement: canvas });
  const nav = { pads: [], getGamepads() { return this.pads; }, userAgent: "", platform: "" };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  return nav;
}

/** In-memory MQTT broker with last-will support. */
export function broker() {
  const clients = [];
  const send = (topic, body) => {
    for (const c of clients) if (c.connected && c.topics.has(topic)) c.emit("message", topic, body);
  };
  return {
    clients,
    connect(_url, opts) {
      const on = {};
      const c = {
        opts, connected: false, topics: new Set(), sent: [],
        on: (k, f) => { on[k] = f; },
        emit: (k, ...a) => on[k]?.(...a),
        subscribe(t, done) { [].concat(t).forEach((x) => c.topics.add(x)); done(); },
        publish(t, body) { c.sent.push([t, body]); send(t, body); },
        end() { c.connected = false; },
        open() { c.connected = true; c.emit("connect"); },
        drop() { c.connected = false; send(opts.will.topic, opts.will.payload); },
      };
      clients.push(c);
      return c;
    },
  };
}
