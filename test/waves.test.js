import { test } from "node:test";
import assert from "node:assert/strict";
import { BeatEmUpWorld } from "../src/beatemup.js";
import { BTN } from "../src/input.js";

const foes = (n, o = {}) => Array.from({ length: n }, () => ({ hp: 10, ...o }));

function setup(players, waves, options = {}) {
  const log = [];
  const world = new BeatEmUpWorld({
    stageWidth: 1000,
    onWaveStart: (i) => log.push(`start ${i}`),
    onWaveClear: (i, last) => log.push(`clear ${i}${last ? " last" : ""}`),
    ...options,
  });
  for (let i = 0; i < players; i++) world.players.push(world.createFighter({ x: 64 + i * 10, y: 174, lives: 3 }));
  world.setWaves(waves);
  return { world, log };
}

function tick(world, held = 0) {
  for (const p of world.players) world.updatePlayer(p, held, 0, null);
  world.updateEnemies(null);
  world.updateCamera();
  world.updateWaves();
}

test("the camera eases to a wave, locks, and unlocks when it is cleared", () => {
  const { world, log } = setup(1, [{ x: 100, enemies: foes(2) }, { x: 5000, enemies: foes(1, { isBoss: true }) }]);
  let last = 0;
  const walk = (n) => {
    for (let i = 0; i < n; i++) {
      world.players[0].hp = 100;
      tick(world, BTN.RIGHT);
      assert.ok(world.camX - last <= 2.4 + 1e-9 && world.camX >= last, `moved ${world.camX - last}`);
      last = world.camX;
    }
  };
  walk(200);
  assert.equal(world.camX, 100);
  assert.equal(world.camLocked, true);
  assert.equal(world.enemies.length, 2);
  assert.deepEqual(log, ["start 0"]);

  world.enemies = [];
  walk(1);
  assert.deepEqual(log, ["start 0", "clear 0"]);
  walk(600);
  assert.equal(world.camX, 1000 - 256); // a wave past the end of the stage still starts
  world.enemies = [];
  walk(20);
  assert.deepEqual(log, ["start 0", "clear 0", "start 1", "clear 1 last"]);
});

test("enemies walk in from off screen and reach the player", () => {
  const { world } = setup(1, [{ x: 0, enemies: foes(6) }]);
  tick(world);
  for (const e of world.enemies) assert.ok(e.x < 0 || e.x > 256);
  assert.ok(new Set(world.enemies.map((e) => `${e.x},${e.y}`)).size === 4);
  for (let i = 0; i < 600; i++) tick(world);
  assert.ok(world.players[0].hp < 100 || world.players[0].lives < 3);
  for (const e of world.enemies) assert.ok(e.x > 0 && e.x < 256);
});

test("co-op adds enemies, caps them on screen, and never copies bosses", () => {
  const { world, log } = setup(4, [{ x: 0, enemies: [...foes(6), { hp: 99, isBoss: true }, { hp: 5, noScale: true }] }]);
  const seen = new Set();
  let most = 0;
  for (let i = 0; i < 2000 && log.length < 2; i++) {
    world.updateWaves();
    world.enemies.forEach((e) => seen.add(e));
    most = Math.max(most, world.enemies.length);
    if (i % 20 === 19) world.enemies.shift();
  }
  const all = [...seen];
  assert.equal(most, 13);
  assert.equal(all.length, 8 + Math.floor(6 * 0.75 * 3));
  assert.equal(all.filter((e) => e.isBoss).length, 1);
  assert.equal(all.filter((e) => e.noScale).length, 1);
  assert.deepEqual(log, ["start 0", "clear 0 last"]);
});

test("a fraction of an extra enemy carries over to the next wave", () => {
  const { world } = setup(2, [{ x: 0, enemies: foes(2) }, { x: 0, enemies: foes(2) }]);
  world.updateWaves();
  assert.equal(world.enemies.length, 3); // 2 + 1.5
  world.enemies = [];
  world.updateWaves();
  world.updateWaves();
  assert.equal(world.enemies.length, 4); // 2 + 1.5 + 0.5 left over
});

test("the co-op camera ignores a player who is out", () => {
  const { world } = setup(2, []);
  world.players[1].x = 240;
  world.players[1].hp = 0;
  world.updateCamera();
  assert.equal(world.camX, 0);
});

test("losing all HP costs a life, then the last life puts the player out", () => {
  const lost = [];
  const { world } = setup(1, [], { onLifeLost: (p) => lost.push(p.lives) });
  const [p] = world.players;
  const die = () => { p.invulnT = 0; world.damagePlayer(p, 999, 1, false, null); };
  die();
  assert.deepEqual([p.lives, p.hp, p.state], [2, 100, "down"]);
  assert.equal(world.damagePlayer(p, 10, 1, false, null), false);
  for (let i = 0; i < 120; i++) tick(world);
  assert.equal(p.state, "idle");
  die();
  die();
  assert.deepEqual([p.lives, p.hp], [0, 0]);
  assert.deepEqual(lost, [2, 1, 0]);
  assert.equal(world.allOut(), true);

  world.rejoin(p);
  assert.deepEqual([p.lives, p.hp, p.state, world.allOut()], [3, 100, "idle", false]);
});

test("a full stage can be played to the end, solo and in co-op", () => {
  for (const players of [1, 2, 4]) {
    const { world, log } = setup(players, [
      { x: 0, enemies: foes(3, { hp: 40 }) },
      { x: 220, enemies: [...foes(2, { hp: 40 }), { hp: 30, ranged: true }] },
      { x: 540, enemies: [{ hp: 90, isBoss: true, guard: true }, { hp: 30, ranged: true }] },
    ]);
    world.players.forEach((p) => { p.lives = 99; });
    const held = world.players.map(() => 0);
    let ticks = 0;
    while (log.at(-1) !== "clear 2 last" && ticks++ < 30000) {
      world.players.forEach((p, i) => {
        // Walk to the nearest enemy's lane, then swing
        const e = [...world.enemies].sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0];
        let m = 0;
        if (!e) m = BTN.RIGHT;
        else {
          if (Math.abs(e.y - p.y) > 6) m |= e.y > p.y ? BTN.DOWN : BTN.UP;
          if (Math.abs(e.x - p.x) > 24 || Math.sign(e.x - p.x) !== p.dir) m |= e.x > p.x ? BTN.RIGHT : BTN.LEFT;
          else if (ticks % 6 === 0) m |= BTN.Y;
        }
        world.updatePlayer(p, m, m & ~held[i], null);
        held[i] = m;
      });
      world.updateEnemies(null);
      world.updateProjectiles(null);
      world.updateCamera();
      world.updateWaves();
    }
    assert.equal(log.at(-1), "clear 2 last", `${players} players stuck: ${log} enemies ${JSON.stringify(world.enemies.map((e) => [e.x, e.y, e.state, e.hp]))}`);
  }
});
