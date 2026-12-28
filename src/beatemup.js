/**
 * S-Squared 2.5D Beat-'Em-Up Physics, Movement & Hit Detection
 * Entities exist on an (x, y) ground plane with vertical elevation (z).
 */

import { BTN } from "./input.js";

const SHOT_GAP = 40;    // ticks between two enemies taking aim
const SHOT_REST = 150;  // ticks before the same enemy may shoot again
const CORNER_WAIT = 36; // ticks between two enemies from the same corner
const QUEUE_GAP = 16;   // ticks between queued enemies once there is room for them
const ITEM_LIFE = 840;  // ticks before an uncollected item vanishes. Throwables and weapons stay.

export class BeatEmUpWorld {
  constructor(options = {}) {
    this.screenW = options.screenW || 256;
    this.screenH = options.screenH || 224;
    this.playTop = options.playTop ?? 132;
    this.playBottom = options.playBottom ?? 214;
    this.gravity = options.gravity ?? 0.28;
    this.camX = 0;
    this.camLocked = false;
    this.stageWidth = options.stageWidth || 2000;

    this.players = [];
    this.enemies = [];
    this.props = [];
    this.pickups = []; // on the floor: { item, x, y, z, vz, life }
    this.thrown = [];  // in flight: { item, x, y, z, vx, vz, owner, life }
    this.projectiles = [];
    this.particles = [];
    this.popups = [];
    this._nextId = 1;
    this._shotGap = 0;

    // Waves: see setWaves()
    this.waves = [];
    this.waveIndex = 0;
    this.foesPerPlayer = options.foesPerPlayer ?? 0.75; // extra enemies per extra player, as a share of the wave
    this.maxFoes = options.maxFoes ?? null;             // on screen at once. Default: no cap solo, 5 + 2 per player in co-op
    this._waveQueue = [];
    this._queueT = 0;
    this._extraFoes = 0;
    this._corner = 0;

    this.onWaveStart = options.onWaveStart || (() => {}); // (index)
    this.onWaveClear = options.onWaveClear || (() => {}); // (index, isLast)
    this.onLifeLost = options.onLifeLost || (() => {});   // (player), out of the fight when player.lives is 0
    this.onPickup = options.onPickup || (() => {});       // (player, item)
    this.onExplode = options.onExplode || (() => {});     // (x, y, item)
  }

  floorY(y, pad = 4) {
    return Math.max(this.playTop + pad, Math.min(this.playBottom - pad, y));
  }

  /**
   * Enemy options: dmg, windup (ticks of warning before a swing), and for shooters ranged: true
   * with standoff, shotRange, shotSpeed and shotColor.
   * drop: an item for spawnPickup(), or a function (enemy) => item or null.
   * Player option: lives (default 1).
   */
  createFighter(opts = {}) {
    return {
      id: this._nextId++,
      x: opts.x ?? 64,
      y: this.floorY(opts.y ?? 172),
      z: 0,
      vx: 0,
      vz: 0,
      dir: opts.dir ?? 1,
      hp: opts.hp ?? 100,
      maxHp: opts.hp ?? 100,
      lives: opts.lives ?? 1,
      startLives: opts.lives ?? 1,
      power: opts.power ?? 50,
      maxPower: 100,
      speedX: opts.speedX ?? 1.85,
      speedY: opts.speedY ?? 1.15,
      jumpVel: opts.jumpVel ?? 4.3,
      state: "idle", // idle | walk | dash | jump | jumpkick | windup | attack | special | grab | throw | hurt | stun | down
      stateT: 0,
      animT: 0,
      invulnT: 0,
      flashT: 0,
      comboStep: 0,
      comboResetT: 0,
      comboBuffer: false,
      lastTapDir: 0,
      lastTapTimer: 0,
      launchB: 0,
      floorT: 0,
      atkHitIds: new Set(),
      isBoss: !!opts.isBoss,
      bodyRadius: opts.bodyRadius ?? 18,
      shield: !!opts.shield,
      guard: false,
      airHits: 0,
      dmg: opts.isBoss ? 13 : 10,
      windup: opts.isBoss ? 20 : 18,
      aiT: 20 + Math.floor(Math.random() * 35), // ticks until the next attack decision
      atkDidHit: false,
      ranged: false,
      standoff: opts.ranged ? 76 : 24,
      shotRange: 120,
      shotSpeed: 2.3,
      shotColor: "#ffb703",
      shotAim: false,
      shotRest: 0,
      drop: null,
      holding: null,  // throwable in hand
      weapon: null,
      weaponHits: 0,  // hits left before the weapon breaks
      enterT: 0,  // ticks to wait before walking in
      laneT: 0,   // ticks to keep to laneY on the way in
      laneY: 0,
      flankSide: opts.flankSide ?? (Math.random() < 0.5 ? 1 : -1),
      ...opts,
    };
  }

  /** Vertical gravity & multi-bounce knockdown integration */
  stepGravity(e, engine) {
    if (e.z > 0 || e.vz !== 0) {
      e.z += e.vz;
      e.vz -= this.gravity;
      if (e.z <= 0 && e.launchB > 0 && e.state === "down") {
        e.z = 0;
        e.vz = 1.0 + e.launchB * 0.1;
        e.launchB--;
        if (e.launchB === 0) e.stateT = 30;
        if (engine) engine.shake(6, 3);
      } else if (e.z <= 0) {
        e.z = 0;
        e.vz = 0;
        if (e.state === "jump" || e.state === "jumpkick") {
          e.state = "idle";
        }
      }
    }
  }

  /** Solid cylinder body-blocking against bosses */
  resolveBodyBlocks(p) {
    if (p.state === "down" || p.state === "special" || p.z > 22) return;
    for (const e of this.enemies) {
      if (!e.isBoss || e.hp <= 0 || e.state === "down" || e.z > 22) continue;
      const r = e.bodyRadius || 20;
      const dx = p.x - e.x;
      const dy = p.y - e.y;
      if (Math.abs(dy) < 9 && Math.abs(dx) < r) {
        const side = Math.sign(dx) || -e.dir || 1;
        p.x = e.x + side * r;
      }
    }
  }

  clampToCamera(p) {
    this.resolveBodyBlocks(p);
    p.x = Math.max(this.camX + 14, Math.min(this.camX + this.screenW - 14, p.x));
    p.y = Math.max(this.playTop, Math.min(this.playBottom, p.y));
  }

  /** Update a player fighter using 16-bit input bitmasks */
  updatePlayer(p, joyCurr, joyDown, engine) {
    p.animT++;
    if (p.invulnT > 0) p.invulnT--;
    if (p.flashT > 0) p.flashT--;
    if (p.lastTapTimer > 0) p.lastTapTimer--;
    if (p.comboResetT > 0 && --p.comboResetT === 0) p.comboStep = 0;

    this.stepGravity(p, engine);

    if (p.state === "hurt") {
      p.x += p.vx;
      p.vx *= 0.82;
      if (--p.stateT <= 0) p.state = p.z > 0 ? "jump" : "idle";
      this.clampToCamera(p);
      return;
    }

    if (p.state === "down") {
      p.x += p.vx;
      if (p.launchB > 0) {
        p.vx *= 0.99;
        const left = this.camX + 16;
        const right = this.camX + this.screenW - 16;
        if ((p.x < left && p.vx < 0) || (p.x > right && p.vx > 0)) {
          p.x = p.x < left ? left : right;
          p.vx = -p.vx * 0.08;
          p.vz = Math.max(p.vz, 1.4);
          p.z = Math.max(p.z, 1);
          if (engine) { engine.shake(10, 4); engine.hitstop(4); }
        }
      } else {
        p.vx *= 0.88;
      }
      p.stateT--;
      p.floorT = p.z > 0 ? 0 : p.floorT + 1;
      if (p.hp > 0) p.invulnT = Math.max(p.invulnT, 2);
      // At 0 HP the player stays down. Restore p.hp and they get up again.
      if (p.hp > 0 && p.stateT <= 0 && p.z === 0 && p.floorT >= 36) {
        p.state = "idle";
        p.floorT = 0;
        p.invulnT = 65; // Classic get-up invulnerability
      }
      this.clampToCamera(p);
      return;
    }

    if (p.state === "special") {
      p.stateT--;
      if (p.stateT > 18) p.x += p.dir * 3.1;
      if (p.stateT === 26 || p.stateT === 12) {
        this.performAoEHitbox(p, p.x + p.dir * 32, p.y, 48, 28, 24, true, engine);
      }
      if (p.stateT <= 0) p.state = "idle";
      this.clampToCamera(p);
      return;
    }

    if (p.state === "grab" || p.state === "throw") {
      if (--p.stateT <= 0) p.state = "idle";
      this.clampToCamera(p);
      return;
    }

    // Trigger Special (requires 33 power)
    if ((joyDown & (BTN.A | BTN.X)) && p.z === 0 && p.power >= 33 &&
        (p.state === "idle" || p.state === "walk" || p.state === "dash" || p.state === "attack")) {
      p.power -= 33;
      p.state = "special";
      p.stateT = 36;
      p.invulnT = 46;
      p.atkHitIds.clear();
      if (engine) engine.shake(14, 3);
      return;
    }

    // Ground 4-hit buffered combo
    if (p.state === "attack") {
      p.stateT--;
      if (joyDown & BTN.Y) p.comboBuffer = true;
      if (p.stateT >= 5 && p.stateT <= 11) {
        this.performMeleeHitbox(p, p.comboStep, engine);
      }
      if (p.stateT <= 0) {
        if (p.comboBuffer && p.comboStep < 3) {
          p.comboBuffer = false;
          p.comboStep++;
          this.startAttack(p, p.comboStep);
        } else {
          p.state = "idle";
          p.comboBuffer = false;
          if (p.comboStep >= 3) p.comboStep = 0;
          else p.comboResetT = 22;
        }
      }
      this.clampToCamera(p);
      return;
    }

    // Airborne movement + Jump Kick
    if (p.state === "jump" || p.state === "jumpkick") {
      if (joyCurr & BTN.LEFT) { p.x -= p.speedX; p.dir = -1; }
      if (joyCurr & BTN.RIGHT) { p.x += p.speedX; p.dir = 1; }
      if (joyCurr & BTN.UP) p.y -= p.speedY * 0.7;
      if (joyCurr & BTN.DOWN) p.y += p.speedY * 0.7;
      if (p.state === "jump" && (joyDown & BTN.Y) && p.holding) {
        this._throwHeld(p);
      } else if (p.state === "jump" && (joyDown & BTN.Y)) {
        p.state = "jumpkick";
        p.atkHitIds.clear();
      }
      if (p.state === "jumpkick") {
        this.performMeleeHitbox(p, 4, engine);
      }
      this.clampToCamera(p);
      return;
    }

    // 8-Way Movement + Double-Tap Dash
    let dx = 0, dy = 0;
    if (joyCurr & BTN.LEFT) dx = -1;
    if (joyCurr & BTN.RIGHT) dx = 1;
    if (joyCurr & BTN.UP) dy = -1;
    if (joyCurr & BTN.DOWN) dy = 1;

    if (joyDown & BTN.LEFT) {
      if (p.lastTapDir === -1 && p.lastTapTimer > 0) p.state = "dash";
      p.lastTapDir = -1; p.lastTapTimer = 14;
    }
    if (joyDown & BTN.RIGHT) {
      if (p.lastTapDir === 1 && p.lastTapTimer > 0) p.state = "dash";
      p.lastTapDir = 1; p.lastTapTimer = 14;
    }

    if (dx !== 0) p.dir = dx;
    const isDash = p.state === "dash" && dx === p.dir;
    const spX = isDash ? p.speedX * 1.65 : p.speedX;

    if (dx !== 0 || dy !== 0) {
      p.x += dx * spX;
      p.y += dy * p.speedY;
      if (!isDash) p.state = "walk";
    } else {
      p.state = "idle";
    }

    if (joyDown & BTN.B) {
      p.state = "jump";
      p.vz = p.jumpVel;
      this.clampToCamera(p);
      return;
    }

    if (joyDown & BTN.Y) {
      if (p.holding) {
        this._throwHeld(p);
        p.state = "throw";
        p.stateT = 10;
      } else if (this._grab(p)) {
        p.state = "grab";
        p.stateT = 8;
      } else {
        this._startCombo(p, isDash);
      }
    }

    this.clampToCamera(p);
  }

  _startCombo(p, isDash) {
    if (isDash) {
      p.comboStep = 3;
      p.x += p.dir * 6;
    } else if (p.comboResetT > 0) {
      p.comboStep = (p.comboStep + 1) % 4;
    } else {
      p.comboStep = 0;
    }
    this.startAttack(p, p.comboStep);
  }

  startAttack(p, step) {
    p.state = "attack";
    p.stateT = step === 3 ? 18 : 13;
    p.atkHitIds.clear();
  }

  /** Axis-aligned 2.5D melee hit detection with multi-hit prevention via atkHitIds Set */
  performMeleeHitbox(p, step, engine) {
    const isFinisher = step === 3 || step === 4;
    const reach = step === 3 ? 34 : 28;
    const hx = p.x + p.dir * (reach * 0.55);
    const mult = p.weapon ? p.weapon.dmgMult ?? 1.5 : 1;
    const dmg = Math.round(([10, 11, 14, 21, 15][step] || 10) * mult);

    for (const e of this.enemies) {
      if (e.hp <= 0 || e.state === "down" || e.invulnT > 0 || p.atkHitIds.has(e.id)) continue;
      if (Math.abs(e.x - hx) <= reach * 0.65 && Math.abs(e.y - p.y) <= 15) {
        p.atkHitIds.add(e.id);

        // Directional shield check
        if (e.shield && e.state !== "stun" && (Math.sign(p.x - e.x) || 1) === e.dir) {
          p.x -= p.dir * 6;
          this.spawnPopup(e.x, e.y - 38, "BLOCKED!", "#9ad1ff");
          continue;
        }

        // Boss aerial guard read
        const airborne = p.state === "jumpkick" || p.z > 0;
        if (e.isBoss && airborne && e.guard) {
          p.vx = -p.dir * 2.6;
          p.x -= p.dir * 6;
          this.spawnPopup(e.x, e.y - 44, "GUARDED!", "#9ad1ff");
          continue;
        }
        if (e.isBoss && !airborne && e.guard) {
          e.guard = false;
          this.spawnPopup(e.x, e.y - 44, "GUARD BROKEN!", "#ffee32");
        }

        this.damageEnemy(e, dmg, p.dir, isFinisher, engine);
        if (p.weapon && --p.weaponHits <= 0) {
          this.spawnPopup(p.x, p.y - 42, `${p.weapon.name || "WEAPON"} BROKE!`, "#adb5bd");
          p.weapon = null;
        }
      }
    }
  }

  performAoEHitbox(owner, cx, cy, rx, ry, dmg, knockdown, engine) {
    for (const e of this.enemies) {
      if (e.hp <= 0 || (e.state === "down" && !knockdown)) continue;
      if (Math.abs(e.x - cx) <= rx && Math.abs(e.y - cy) <= ry) {
        const kDir = e.x >= owner.x ? 1 : -1;
        this.damageEnemy(e, dmg, kDir, knockdown, engine);
      }
    }
  }

  damageEnemy(e, dmg, knockDir, knockdown, engine) {
    e.hp = Math.max(0, e.hp - dmg);
    e.flashT = 8;
    if (engine) {
      engine.hitstop(knockdown ? 4 : 2);
      if (knockdown) engine.shake(7, 2);
    }
    this.spawnPopup(e.x, e.y - 34, `-${dmg}`, knockdown ? "#ffd60a" : "#ffffff");

    if (e.hp <= 0) {
      e.state = "down";
      e.stateT = 35;
      e.vx = knockDir * 2.6;
      e.vz = 3.0;
      const item = typeof e.drop === "function" ? e.drop(e) : e.drop;
      e.drop = null;
      // Kept on screen, so a drop can always be reached
      if (item) this.spawnPickup(item, Math.max(this.camX + 14, Math.min(this.camX + this.screenW - 14, e.x)), e.y);
      return;
    }

    if (knockdown) {
      e.state = "down";
      e.stateT = e.isBoss ? 28 : 42;
      e.vx = knockDir * (e.isBoss ? 2.1 : 2.8);
      e.vz = 2.6;
      e.invulnT = 18;
    } else {
      e.state = "hurt";
      e.stateT = e.isBoss ? 12 : 18;
      e.vx = knockDir * 1.1;
    }
  }

  /**
   * Hurt a player. Returns false when the hit is ignored (already out, invulnerable, or mid-special).
   * Losing all HP costs a life and refills HP. With no lives left the player stays down until
   * rejoin(), or until your game restores p.hp.
   */
  damagePlayer(p, dmg, knockDir, knockdown, engine) {
    if (p.hp <= 0 || p.invulnT > 0 || p.state === "special") return false;
    p.hp = Math.max(0, p.hp - dmg);
    p.flashT = 8;
    p.comboStep = 0;
    p.comboBuffer = false;
    if (engine) {
      engine.hitstop(3);
      engine.shake(6, 2);
    }
    this.spawnPopup(p.x, p.y - 34, `-${dmg}`, "#ff4d6d");
    if (p.holding) {
      this.spawnPickup(p.holding, p.x - knockDir * 10, p.y, 2.2);
      p.holding = null;
    }

    const lostLife = p.hp <= 0;
    if (lostLife || knockdown) {
      p.state = "down";
      p.stateT = 30;
      p.floorT = 0;
      p.launchB = 0;
      p.vx = knockDir * 2.3;
      p.vz = lostLife ? 2.8 : 2.4;
      p.invulnT = 50;
    } else {
      p.state = "hurt";
      p.stateT = 14;
      p.vx = knockDir * 1.3;
      p.invulnT = 26;
    }

    if (lostLife) {
      p.lives = Math.max(0, p.lives - 1);
      if (p.lives > 0) {
        p.hp = p.maxHp;
        p.power = Math.max(p.power, 33);
        p.invulnT = 100;
      } else {
        p.weapon = null;
        p.weaponHits = 0;
      }
      this.onLifeLost(p);
    }
    return true;
  }

  /** True when every player is out of lives and HP. */
  allOut() {
    return this.players.length > 0 && this.players.every((p) => p.hp <= 0);
  }

  /** Bring back a player who is out, with a fresh set of lives. */
  rejoin(p, lives = p.startLives) {
    p.lives = lives;
    p.hp = p.maxHp;
    p.power = Math.max(p.power, 66);
    p.state = "idle";
    p.stateT = p.floorT = p.launchB = 0;
    p.z = p.vz = p.vx = 0;
    p.invulnT = 90;
  }

  /**
   * Set the stage's fights, in order from left to right:
   * [{ x: 200, enemies: [{ hp: 40 }, { hp: 30, ranged: true }] }, { x: 500, enemies: [{ hp: 200, isBoss: true }] }]
   * The camera locks when it reaches x and unlocks when every enemy is gone. Each enemy is a set of
   * createFighter() options. Co-op adds copies, except of bosses and enemies marked noScale: true.
   */
  setWaves(waves) {
    const maxCam = Math.max(0, this.stageWidth - this.screenW);
    this.waves = waves.map((w) => ({ ...w, x: Math.max(0, Math.min(maxCam, w.x)) }));
    this.waveIndex = 0;
    this.camLocked = false;
    this._waveQueue = [];
    this._extraFoes = 0;
  }

  /** Lock, spawn and unlock. Call once per tick after updateCamera(). */
  updateWaves() {
    const wave = this.waves[this.waveIndex];
    if (!wave) return;

    if (!this.camLocked) {
      if (this.camX < wave.x) return;
      this.camLocked = true;
      const list = this._scaleWave(wave.enemies);
      list.splice(0, this._foeCap()).forEach((o, i) => this._spawnFromCorner(o, Math.floor(i / 4) * CORNER_WAIT));
      this._waveQueue = list;
      this._queueT = 0;
      this.onWaveStart(this.waveIndex);
      return;
    }

    if (this._waveQueue.length) {
      if (++this._queueT >= QUEUE_GAP && this.enemies.length < this._foeCap()) {
        this._queueT = 0;
        this._spawnFromCorner(this._waveQueue.shift());
      }
    } else if (this.enemies.length === 0) {
      const cleared = this.waveIndex++;
      this.camLocked = false;
      this.onWaveClear(cleared, this.waveIndex >= this.waves.length);
    }
  }

  _foeCap() {
    const n = this.players.length;
    return Math.max(1, this.maxFoes ?? (n > 1 ? 5 + 2 * n : Infinity));
  }

  /** Extra enemies for extra players. Fractions carry over to the next wave. */
  _scaleWave(enemies) {
    const pool = enemies.filter((o) => !o.isBoss && !o.noScale);
    const list = [...enemies];
    this._extraFoes += pool.length * this.foesPerPlayer * Math.max(0, this.players.length - 1);
    for (let i = 0; this._extraFoes >= 1 && pool.length; i++, this._extraFoes--) list.push(pool[i % pool.length]);
    return list;
  }

  /** Enemies take turns coming in from the four corners of the floor. */
  _spawnFromCorner(opts, enterT = 0) {
    const corner = this._corner++ % 4;
    const side = corner % 2 ? 1 : -1;
    const y = corner < 2 ? this.playTop + 4 : this.playBottom - 4;
    this.enemies.push(this.createFighter({
      x: side > 0 ? this.camX + this.screenW + 20 : this.camX - 20,
      y, dir: -side, flankSide: side, enterT, laneT: 300, laneY: y,
      ...opts,
    }));
  }

  /**
   * Put an item on the floor. popVz is how hard it pops up. An item is a plain object:
   * - { name, hp, power }                 collected by walking over it
   * - { kind: "throw", name, dmgMult, stun }  grabbed and thrown with attack, stuns whoever it hits
   * - { kind: "throw", bomb: true, blast }    takes a share of max HP from everyone nearby
   * - { kind: "weapon", name, hits, dmgMult } grabbed with attack, breaks after that many hits
   * Add any fields your game needs, such as a score or a sprite.
   */
  spawnPickup(item, x, y, popVz = 2.6) {
    const stays = item.kind === "throw" || item.kind === "weapon";
    const pk = { item, x, y: this.floorY(y, 2), z: 4, vz: popVz, life: item.life ?? (stays ? Infinity : ITEM_LIFE) };
    this.pickups.push(pk);
    return pk;
  }

  /** Move items on the floor and in the air, and collect what players walk over. Call once per tick. */
  updateItems(engine) {
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pk = this.pickups[i];
      if (pk.z > 0 || pk.vz !== 0) {
        pk.z += pk.vz;
        pk.vz -= 0.24;
        if (pk.z <= 0) pk.z = pk.vz = 0;
      }
      if (--pk.life <= 0) { this.pickups.splice(i, 1); continue; }
      if (pk.item.kind === "throw" || pk.item.kind === "weapon") continue; // needs the attack button

      const p = this.players.find((q) =>
        q.hp > 0 && Math.abs(pk.x - q.x) < 16 && Math.abs(pk.y - q.y) < 14 && q.z < 16);
      if (!p) continue;
      this.pickups.splice(i, 1);
      const heal = Math.min(p.maxHp - p.hp, pk.item.hp || 0);
      p.hp += heal;
      p.power = Math.min(p.maxPower, p.power + (pk.item.power || 0));
      const text = heal > 0 ? `+${heal} HP` : pk.item.name;
      if (text) this.spawnPopup(pk.x, pk.y - 18, text, "#ffe66d");
      this.onPickup(p, pk.item);
    }

    for (let i = this.thrown.length - 1; i >= 0; i--) {
      const t = this.thrown[i];
      t.x += t.vx;
      t.z += t.vz;
      t.vz -= 0.16;
      t.life--;
      const [rx, ry, rz] = t.item.bomb ? [18, 14, 30] : [14, 12, 40];
      const e = this.enemies.find((o) =>
        o.hp > 0 && (t.item.bomb || o.state !== "down") &&
        Math.abs(o.x - t.x) < rx && Math.abs(o.y - t.y) < ry && Math.abs(t.z - o.z) < rz);
      if (!e && t.z > 0 && t.life > 0) continue;
      this.thrown.splice(i, 1);
      if (t.item.bomb) this._explode(t, engine);
      else if (e) this._hitWithItem(e, t, engine);
    }
  }

  /** Pick up the throwable or weapon the player is standing on. */
  _grab(p) {
    const i = this.pickups.findIndex((pk) =>
      (pk.item.kind === "throw" || pk.item.kind === "weapon") &&
      pk.z <= 0 && Math.abs(pk.x - p.x) < 15 && Math.abs(pk.y - p.y) < 12);
    if (i < 0) return false;
    const [{ item }] = this.pickups.splice(i, 1);
    if (item.kind === "weapon") {
      p.weapon = item;
      p.weaponHits = item.hits ?? 5;
    } else {
      p.holding = item;
    }
    if (item.name) this.spawnPopup(p.x, p.y - 44, `GOT ${item.name}!`, "#ffd60a");
    this.onPickup(p, item);
    return true;
  }

  _throwHeld(p) {
    const item = p.holding;
    p.holding = null;
    this.thrown.push({
      item, owner: p, x: p.x + p.dir * 8, y: p.y, z: p.z > 0 ? p.z + 14 : 22,
      vx: p.dir * (item.bomb ? 2.6 : 4.2), vz: item.bomb ? 1.6 : p.z > 0 ? 0.9 : 1.2, life: 90,
    });
  }

  /** A thrown item gets past shields. It stuns enemies and breaks a boss's guard. */
  _hitWithItem(e, t, engine) {
    const mult = t.item.dmgMult ?? 1.5;
    let dmg = Math.round(14 * mult);
    if (e.isBoss) {
      e.guard = false;
      dmg = Math.max(dmg, Math.ceil(e.maxHp * 0.03 * mult));
    }
    this.damageEnemy(e, dmg, Math.sign(t.vx), false, engine);
    if (e.isBoss || e.hp <= 0) return;
    e.state = "stun";
    e.stateT = t.item.stun ?? 150;
    e.vx = 0;
    e.invulnT = 0;
  }

  _explode(t, engine) {
    if (engine) {
      engine.hitstop(10);
      engine.shake(22, 4);
    }
    this.spawnPopup(t.x, t.y - 56, t.item.boom || "BOOM!", "#ffb703");
    this.onExplode(t.x, t.y, t.item);
    for (const e of this.enemies) {
      if (e.hp <= 0 || Math.abs(e.x - t.x) > 60 || Math.abs(e.y - t.y) > 34) continue;
      e.guard = false;
      this.damageEnemy(e, Math.ceil(e.maxHp * (t.item.blast ?? 0.6)), e.x >= t.x ? 1 : -1, true, engine);
    }
  }

  /** Closest player still standing, or null. Depth counts double because lanes are narrow. */
  nearestPlayer(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const p of this.players) {
      if (p.hp <= 0) continue;
      const d = Math.abs(p.x - x) + Math.abs(p.y - y) * 2;
      if (d < bestDist) { bestDist = d; best = p; }
    }
    return best;
  }

  /** Shooters take turns: a short gap between shots and a cap that grows with the player count. */
  _canShoot(e) {
    if (this._shotGap > 0 || e.shotRest > 0) return false;
    const aiming = this.enemies.filter((o) => o.state === "windup" && o.shotAim).length;
    const standing = this.players.filter((p) => p.hp > 0).length;
    return this.projectiles.length + aiming < 1 + Math.ceil(standing / 2);
  }

  /** Start a windup if the target is in reach. */
  _tryAttack(e, target) {
    if (--e.aiT > 0) return;
    e.aiT = 14;
    if (e.x <= this.camX + 6 || e.x >= this.camX + this.screenW - 6) return; // never from off screen
    const dx = Math.abs(target.x - e.x);
    const dy = Math.abs(target.y - e.y);
    const melee = dx <= (e.isBoss ? 40 : 30) && dy <= 13;
    if (!melee && !(e.ranged && dx < e.shotRange && dy <= 14 && this._canShoot(e))) return;

    e.shotAim = !melee;
    if (e.shotAim) {
      this._shotGap = SHOT_GAP;
      e.shotRest = SHOT_REST;
    }
    e.state = "windup";
    e.stateT = e.windup;
    if (Math.random() < 0.35) e.flankSide *= -1;
  }

  _updateAttack(e, engine) {
    e.stateT--;
    if (e.state === "windup") {
      if (e.stateT > 0) return;
      e.state = "attack";
      e.stateT = e.isBoss ? 18 : 14;
      e.atkDidHit = e.shotAim;
      if (e.shotAim) {
        this.projectiles.push({
          x: e.x + e.dir * 12, y: e.y, vx: e.dir * e.shotSpeed,
          dmg: e.dmg, life: 110, color: e.shotColor,
        });
      }
      return;
    }

    if (!e.atkDidHit && e.stateT >= 5 && e.stateT <= 12) {
      const reach = e.isBoss ? 34 : 24;
      const hx = e.x + e.dir * (reach * 0.55);
      for (const p of this.players) {
        if (Math.abs(p.x - hx) <= reach * 0.65 && Math.abs(p.y - e.y) <= 13 && p.z < 18 &&
            this.damagePlayer(p, e.dmg, e.dir, e.isBoss, engine)) {
          e.atkDidHit = true;
        }
      }
    }
    if (e.stateT <= 0) {
      e.state = "idle";
      e.aiT = e.isBoss ? 28 : 32 + Math.floor(Math.random() * 26);
    }
  }

  /** Move enemy shots and hit players. Call once per tick if any enemy is ranged. */
  updateProjectiles(engine) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const s = this.projectiles[i];
      s.x += s.vx;
      s.life--;
      const hit = this.players.find((p) =>
        p.hp > 0 && Math.abs(s.x - p.x) < 12 && Math.abs(s.y - p.y) < 11 && p.z < 16);
      if (hit) this.damagePlayer(hit, s.dmg, Math.sign(s.vx), false, engine);
      if (hit || s.life <= 0 || s.x < this.camX - 20 || s.x > this.camX + this.screenW + 20) {
        this.projectiles.splice(i, 1);
      }
    }
  }

  /** Flanking AI: chase the nearest player, telegraph, then strike or shoot. Siblings keep apart. */
  updateEnemies(engine) {
    if (this._shotGap > 0) this._shotGap--;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.animT++;
      if (e.invulnT > 0) e.invulnT--;
      if (e.flashT > 0) e.flashT--;
      if (e.shotRest > 0) e.shotRest--;
      this.stepGravity(e, engine);

      if (e.state === "hurt" || e.state === "down") {
        e.x += e.vx;
        e.vx *= 0.86;
        if (--e.stateT <= 0 && e.z === 0) {
          if (e.hp <= 0) { this.enemies.splice(i, 1); continue; }
          e.state = "idle";
        }
        continue;
      }

      if (e.state === "stun") {
        if (--e.stateT <= 0) { e.state = "idle"; e.aiT = 20; }
        continue;
      }

      if (e.state === "windup" || e.state === "attack") {
        this._updateAttack(e, engine);
        continue;
      }

      if (e.enterT > 0) { e.enterT--; e.state = "idle"; continue; }

      const target = this.nearestPlayer(e.x, e.y);
      if (!target) { e.state = "idle"; continue; }

      const distX = target.x - e.x;
      e.dir = distX >= 0 ? 1 : -1;

      // Player near the screen edge: take the side with room, because nobody attacks from off screen.
      const side = target.x + e.flankSide * e.standoff;
      if (side < this.camX + 8 || side > this.camX + this.screenW - 8) {
        e.flankSide = target.x < this.camX + this.screenW / 2 ? 1 : -1;
      }

      const desiredX = target.x + e.flankSide * e.standoff;
      if (e.laneT > 0) e.laneT = Math.abs(distX) < e.standoff + 36 ? 0 : e.laneT - 1;
      const desiredY = e.laneT > 0 ? e.laneY : target.y + ((i % 3) - 1) * 5;
      let moved = false;

      if (Math.abs(desiredX - e.x) > 4) {
        e.x += Math.sign(desiredX - e.x) * (e.speedX * 0.55);
        moved = true;
      }
      if (Math.abs(desiredY - e.y) > 3) {
        e.y += Math.sign(desiredY - e.y) * (e.speedY * 0.55);
        moved = true;
      }
      e.state = moved ? "walk" : "idle";

      // Sibling separation
      for (let j = 0; j < this.enemies.length; j++) {
        if (i === j) continue;
        const o = this.enemies[j];
        const ox = e.x - o.x;
        const oy = e.y - o.y;
        if (Math.abs(ox) < 14 && Math.abs(oy) < 8) {
          e.x += ox >= 0 ? 0.5 : -0.5;
          e.y += oy >= 0 ? 0.35 : -0.35;
        }
      }

      e.y = Math.max(this.playTop, Math.min(this.playBottom, e.y));
      this._tryAttack(e, target);
    }
  }

  spawnPopup(x, y, text, color = "#ffffff") {
    this.popups.push({ x, y, text, color, life: 36 });
  }

  /** Ease forward with the players still standing, and stop at the next wave. Never scrolls back. */
  updateCamera() {
    const xs = this.players.filter((p) => p.hp > 0).map((p) => p.x);
    if (this.camLocked || xs.length === 0) return;
    const coop = xs.length > 1;
    const leadX = Math.max(...xs);
    const avgX = xs.reduce((sum, x) => sum + x, 0) / xs.length;
    const anchorX = avgX * 0.65 + leadX * 0.35; // in co-op the leader can't drag everyone else along
    const stop = Math.min(this.stageWidth - this.screenW, this.waves[this.waveIndex]?.x ?? Infinity);
    const delta = Math.min(stop, anchorX - this.screenW * 0.42) - this.camX;
    if (delta <= 0) return;
    this.camX += delta < 0.25 ? delta : Math.min(coop ? 1.8 : 2.4, delta * (coop ? 0.055 : 0.075));
  }
}
