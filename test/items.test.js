import { test } from "node:test";
import assert from "node:assert/strict";
import { BeatEmUpWorld } from "../src/beatemup.js";
import { BTN } from "../src/input.js";

const BRICK = { kind: "throw", name: "BRICK" };
const BOMB = { kind: "throw", bomb: true };
const BAT = { kind: "weapon", name: "BAT", hits: 2 };

function setup(enemies = [], options = {}) {
  const world = new BeatEmUpWorld(options);
  const p = world.createFighter({ x: 100, y: 174 });
  world.players.push(p);
  world.enemies = enemies.map((o) => world.createFighter({ y: 174, aiT: 1e9, speedX: 0, speedY: 0, ...o }));
  return { world, p };
}

function tick(world, n = 1, down = 0) {
  for (let i = 0; i < n; i++) {
    for (const p of world.players) world.updatePlayer(p, 0, i === 0 ? down : 0, null);
    world.updateEnemies(null);
    world.updateItems(null);
  }
}

test("walking over an item heals, fills power and reports it once", () => {
  const got = [];
  const { world, p } = setup([], { onPickup: (q, item) => got.push([q, item]) });
  const item = { name: "COMBO", hp: 30, power: 90 };
  p.hp = 90;
  world.spawnPickup(item, 105, 174);
  tick(world, 3);
  assert.deepEqual([p.hp, p.power], [100, 100]);
  assert.deepEqual(got, [[p, item]]);
  assert.equal(world.pickups.length, 0);
});

test("food expires, while throwables and weapons stay", () => {
  const { world } = setup();
  for (const item of [{ hp: 5 }, BRICK, BAT]) world.spawnPickup(item, 220, 174);
  tick(world, 1000);
  assert.deepEqual(world.pickups.map((pk) => pk.item), [BRICK, BAT]);
  assert.ok(world.pickups.every((pk) => pk.z === 0));
});

test("attack grabs a throwable, then throws it and stuns through a shield", () => {
  const { world, p } = setup([{ x: 170, hp: 60, shield: true, dir: -1 }]);
  const [e] = world.enemies;
  world.spawnPickup(BRICK, 100, 174, 0).z = 0;
  tick(world, 1, BTN.Y);
  assert.equal(p.holding, BRICK);
  assert.equal(p.state, "grab");
  tick(world, 10);
  tick(world, 1, BTN.Y);
  assert.equal(p.holding, null);
  assert.equal(p.state, "throw");
  tick(world, 25);
  assert.equal(e.hp, 60 - 21);
  assert.equal(e.state, "stun");

  // The shield is down while stunned
  world.performMeleeHitbox(Object.assign(p, { x: 150, atkHitIds: new Set() }), 0, null);
  assert.equal(e.hp, 60 - 31);
});

test("stun wears off", () => {
  const { world } = setup([{ x: 170, hp: 60 }]);
  const [e] = world.enemies;
  world._hitWithItem(e, { item: { ...BRICK, stun: 20 }, vx: 4 }, null);
  tick(world, 19);
  assert.equal(e.state, "stun");
  tick(world, 1);
  assert.equal(e.state, "idle");
});

test("a throw from the air works, and a miss lands harmlessly", () => {
  const { world, p } = setup();
  p.holding = BRICK;
  tick(world, 1, BTN.B);
  tick(world, 5);
  tick(world, 1, BTN.Y);
  assert.equal(p.state, "jump");
  assert.equal(world.thrown.length, 1);
  tick(world, 100);
  assert.equal(world.thrown.length, 0);
});

test("a thrown item breaks a boss's guard without stunning", () => {
  const { world, p } = setup([{ x: 150, hp: 1000, isBoss: true, guard: true }]);
  const [e] = world.enemies;
  p.holding = BRICK;
  tick(world, 1, BTN.Y);
  tick(world, 20);
  assert.equal(e.hp, 1000 - 45);
  assert.equal(e.guard, false);
  assert.notEqual(e.state, "stun");
});

test("a bomb hurts everyone nearby by share of max HP", () => {
  const booms = [];
  const { world, p } = setup(
    [{ x: 160, hp: 50 }, { x: 180, hp: 200, isBoss: true, guard: true }, { x: 300, hp: 50 }],
    { onExplode: (x, y, item) => booms.push(item) },
  );
  const [a, b, c] = world.enemies;
  p.holding = BOMB;
  tick(world, 1, BTN.Y);
  tick(world, 60);
  assert.deepEqual([a.hp, b.hp, c.hp], [20, 80, 50]);
  assert.deepEqual(booms, [BOMB]);
});

test("a weapon adds damage and breaks after its hits", () => {
  const { world, p } = setup([{ x: 120, hp: 100 }]);
  const [e] = world.enemies;
  world.spawnPickup(BAT, 100, 174, 0).z = 0;
  tick(world, 1, BTN.Y);
  assert.equal(p.weapon, BAT);
  const swing = () => { const was = e.hp; e.state = "idle"; p.atkHitIds.clear(); world.performMeleeHitbox(p, 0, null); return was - e.hp; };
  assert.deepEqual([swing(), swing(), swing()], [15, 15, 10]);
  assert.equal(p.weapon, null);
});

test("a hit knocks a held item loose, and going out loses the weapon", () => {
  const { world, p } = setup();
  p.holding = BRICK;
  p.weapon = BAT;
  world.damagePlayer(p, 10, 1, false, null);
  assert.equal(p.holding, null);
  assert.equal(world.pickups[0].item, BRICK);
  assert.equal(p.weapon, BAT);
  p.invulnT = 0;
  world.damagePlayer(p, 999, 1, false, null);
  assert.equal(p.weapon, null);
});

test("enemies drop their item once, on screen", () => {
  const { world } = setup([{ x: -10, hp: 5, drop: BRICK }, { x: 200, hp: 5, drop: () => null }]);
  for (const e of world.enemies) { world.damageEnemy(e, 10, 1, false, null); world.damageEnemy(e, 10, 1, false, null); }
  assert.equal(world.pickups.length, 1);
  assert.equal(world.pickups[0].x, 14);
});
