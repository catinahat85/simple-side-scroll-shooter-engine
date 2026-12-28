import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { installDom, canvas, broker } from "./helpers.js";
import { NetMultiplayer } from "../src/net.js";

beforeEach(() => { installDom(); });

function setup(t, guests = 1) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const mqtt = broker();
  const host = new NetMultiplayer({ mqtt });
  const code = host.hostRoom(canvas());
  mqtt.clients[0].open();
  const list = [];
  for (let i = 0; i < guests; i++) list.push(join(mqtt, code));
  t.after(() => { list.forEach((g) => g.net.leave()); host.leave(); });
  return { mqtt, host, code, hostMq: mqtt.clients[0], list, g: list[0] };
}

function join(mqtt, code, extra = {}) {
  const log = [];
  const net = new NetMultiplayer({ mqtt, onDisconnect: (r) => log.push(r), ...extra });
  net.joinRoom(code);
  const mq = mqtt.clients.at(-1);
  mq.open();
  return { net, mq, log };
}

test("quick taps are played back one change per tick", (t) => {
  const { host, g } = setup(t);
  g.net.sendInput(0x4000);
  g.net.sendInput(0);
  host.pumpInputs();
  assert.equal(host.remoteMasks[1], 0x4000);
  host.pumpInputs();
  assert.equal(host.remoteMasks[1], 0);
});

test("a held button stays held while the guest keeps sending, then lets go", (t) => {
  const { host, g } = setup(t);
  for (let i = 0; i < 40; i++) { g.net.sendInput(0x100); host.pumpInputs(); t.mock.timers.tick(100); }
  assert.equal(host.remoteMasks[1], 0x100);
  t.mock.timers.tick(1600);
  host.pumpInputs();
  assert.equal(host.remoteMasks[1], 0);
});

test("a guest lets go when the window loses focus", (t) => {
  const { host, g } = setup(t);
  g.net.sendInput(0x100);
  host.pumpInputs();
  window.fire("blur");
  host.pumpInputs();
  assert.equal(host.remoteMasks[1], 0);
});

test("a guest keeps knocking until the host answers", (t) => {
  const { mqtt, host, hostMq, code } = setup(t, 0);
  hostMq.connected = false;
  const g = join(mqtt, code);
  assert.equal(g.net.connected, false);
  hostMq.connected = true;
  t.mock.timers.tick(1000);
  assert.equal(g.net.connected, true);
  t.mock.timers.tick(20000);
  assert.deepEqual(g.log, []);
  g.net.leave();
  assert.equal(host.slots[1].occupied, false);
});

test("joining a room with no host times out", (t) => {
  const { mqtt } = setup(t, 0);
  const g = join(mqtt, "000000x");
  t.mock.timers.tick(12000);
  assert.deepEqual(g.log, ["timeout"]);
  assert.equal(g.net.role, null);
});

test("guests are told when the host closes the room", (t) => {
  const { host, g } = setup(t);
  host.leave();
  assert.deepEqual(g.log, ["closed"]);
});

test("guests wait for a dropped host, then give up", (t) => {
  const { hostMq, g } = setup(t);
  hostMq.drop();
  t.mock.timers.tick(10000);
  hostMq.open();
  t.mock.timers.tick(30000);
  assert.deepEqual(g.log, []);
  hostMq.drop();
  t.mock.timers.tick(20000);
  assert.deepEqual(g.log, ["lost"]);
});

test("a dropped guest gets the same seat back", (t) => {
  const { mqtt, host, code, list } = setup(t, 2);
  list[0].mq.drop();
  assert.equal(host.slots[1].occupied, false);
  const late = join(mqtt, code);
  assert.equal(late.net.slotIndex, 3);
  list[0].mq.open();
  assert.equal(list[0].net.slotIndex, 1);
  assert.equal(host.slots[1].occupied, true);
  t.mock.timers.tick(30000);
  assert.deepEqual(list[0].log, []);
  late.net.leave();
});

test("kick, full room and return to lobby", (t) => {
  const { mqtt, host, code, list } = setup(t, 3);
  const extra = join(mqtt, code);
  assert.deepEqual(extra.log, ["full"]);
  host.kick(2);
  assert.deepEqual(list[1].log, ["kicked"]);
  assert.equal(host.slots[2].occupied, false);

  host.startSession();
  assert.equal(list[0].net.started, true);
  host.returnToLobby();
  assert.equal(list[0].net.started, false);
  assert.equal(host._frameTimer, null);
  assert.equal(host.slots[1].occupied, true);
});

test("fallback frames continue until video frames are decoded, and resume on a stall", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const mqtt = broker();
  const peers = [];
  class Peer {
    constructor() { this.on_ = {}; peers.push(this); }
    on(k, f) { this.on_[k] = f; }
    destroy() {}
  }
  const host = new NetMultiplayer({ mqtt });
  const code = host.hostRoom(canvas());
  mqtt.clients[0].open();
  const seen = [];
  const pics = [];
  const g = join(mqtt, code, { Peer, onVideoActive: (v) => seen.push(v), onFallbackFrame: (f) => pics.push(f) });
  host.startSession();
  const relay = () => mqtt.clients[0].publish(`${host.topicBase}${code}/frame`, "jpg");
  const step = async (ms) => {
    for (let i = 0; i < ms / 400; i++) { t.mock.timers.tick(400); await new Promise((r) => setImmediate(r)); }
  };

  let framesDecoded = 0;
  const on = {};
  const stats = async () => new Map([["v", { type: "inbound-rtp", kind: "video", framesDecoded }]]);
  peers[0].on_.call({ answer() {}, on: (k, f) => { on[k] = f; }, peerConnection: { getStats: stats } });
  on.stream({});
  await step(4000);
  relay();
  assert.equal(host._guests[0].rtcOk, false);
  assert.equal(pics.length, 1);

  framesDecoded = 5;
  await step(400);
  relay();
  assert.equal(host._guests[0].rtcOk, true);
  assert.equal(pics.length, 1);

  await step(3200);
  relay();
  assert.equal(host._guests[0].rtcOk, false);
  assert.equal(pics.length, 2);
  assert.deepEqual(seen, [true, false]);
  g.net.leave();
  host.leave();
});
