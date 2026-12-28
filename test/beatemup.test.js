import { test } from "node:test";
import assert from "node:assert/strict";
import { BeatEmUpWorld } from "../src/beatemup.js";
import { BTN } from "../src/input.js";

function setup(players, enemies) {
  const world = new BeatEmUpWorld();
  world.players = players.map((o) => world.createFighter({ y: 174, ...o }));
  world.enemies = enemies.map((o) => world.createFighter({ y: 174, aiT: 1, ...o }));
  return world;
}

function run(world, ticks, each = () => {}) {
  for (let i = 0; i < ticks; i++) {
    for (const p of world.players) world.updatePlayer(p, 0, 0, null);
    world.updateEnemies(null);
    world.updateProjectiles(null);
    each(i);
  }
}

test("an enemy telegraphs, then strikes once per swing", () => {
  const world = setup([{ x: 100 }], [{ x: 124, flankSide: 1, dmg: 9 }]);
  const [p] = world.players;
  const [e] = world.enemies;
  run(world, 1);
  assert.equal(e.state, "windup");
  run(world, 17);
  assert.equal(p.hp, 100);
  run(world, 15);
  assert.equal(p.hp, 91);
  assert.equal(e.state, "idle");
});

test("a jump or a lane change dodges the strike", () => {
  for (const dodge of [(p) => { p.z = 30; p.vz = 0; }, (p) => { p.y += 20; }]) {
    const world = setup([{ x: 100 }], [{ x: 124, flankSide: 1 }]);
    world.updateEnemies(null);
    dodge(world.players[0]);
    for (let i = 0; i < 32; i++) world.updateEnemies(null);
    assert.equal(world.players[0].hp, 100);
  }
});

test("hitting an enemy during its windup stops the attack", () => {
  const world = setup([{ x: 100 }], [{ x: 124, flankSide: 1 }]);
  run(world, 5);
  world.damageEnemy(world.enemies[0], 5, 1, false, null);
  run(world, 17);
  assert.equal(world.players[0].hp, 100);
});

test("enemies attack from both screen edges", () => {
  for (const [x, flankSide] of [[14, -1], [242, 1]]) {
    const world = setup([{ x }], [{ x: 128, flankSide }]);
    run(world, 400);
    assert.ok(world.players[0].hp < 100, `player at x=${x} was never hit`);
  }
});

test("enemies go for the nearest player and skip one who is out", () => {
  const world = setup([{ x: 30 }, { x: 200 }], [{ x: 170 }]);
  const [a, b] = world.players;
  assert.equal(world.nearestPlayer(170, 174), b);
  b.hp = 0;
  assert.equal(world.nearestPlayer(170, 174), a);
  a.hp = 0;
  assert.equal(world.nearestPlayer(170, 174), null);
  run(world, 5);
  assert.equal(world.enemies[0].state, "idle");
});

test("damagePlayer respects invulnerability and specials", () => {
  const world = setup([{ x: 100 }], []);
  const [p] = world.players;
  assert.equal(world.damagePlayer(p, 10, 1, false, null), true);
  assert.equal(p.state, "hurt");
  assert.equal(world.damagePlayer(p, 10, 1, false, null), false);
  p.invulnT = 0;
  p.state = "special";
  assert.equal(world.damagePlayer(p, 10, 1, false, null), false);
  assert.equal(p.hp, 90);
});

test("a boss strike knocks down, and the player gets up", () => {
  const world = setup([{ x: 100 }], [{ x: 124, flankSide: 1, isBoss: true }]);
  const [p] = world.players;
  run(world, 34);
  assert.equal(p.state, "down");
  world.enemies = [];
  run(world, 120);
  assert.equal(p.state, "idle");
});

test("a player at 0 HP stays down until hp is restored", () => {
  const world = setup([{ x: 100, hp: 5 }], []);
  const [p] = world.players;
  world.damagePlayer(p, 10, 1, false, null);
  run(world, 300);
  assert.equal(p.hp, 0);
  assert.equal(p.state, "down");
  p.hp = 100;
  run(world, 2);
  assert.equal(p.state, "idle");
});

test("a player hit in the air can't jump again before landing", () => {
  const world = setup([{ x: 100 }], []);
  const [p] = world.players;
  world.updatePlayer(p, BTN.B, BTN.B, null);
  for (let i = 0; i < 8; i++) world.updatePlayer(p, 0, 0, null);
  world.damagePlayer(p, 5, 1, false, null);
  for (let i = 0; i < 14; i++) world.updatePlayer(p, 0, 0, null);
  assert.ok(p.z > 0);
  const vz = p.vz;
  world.updatePlayer(p, BTN.B, BTN.B, null);
  assert.ok(p.vz < vz);
});

test("shooters hit from range and take turns", () => {
  const shooters = Array.from({ length: 6 }, (_, i) => ({ x: 160 + i * 14, y: 168 + i * 3, ranged: true, flankSide: 1 }));
  const world = setup([{ x: 60, hp: 10000 }], shooters);
  let most = 0;
  run(world, 1500, () => { most = Math.max(most, world.projectiles.length); });
  assert.ok(world.players[0].hp < 10000);
  assert.ok(most >= 1 && most <= 2, `${most} shots in the air`);
});
