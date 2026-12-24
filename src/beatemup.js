/**
 * S-Squared 2.5D Beat-'Em-Up Physics, Movement & Hit Detection
 * Entities exist on an (x, y) ground plane with vertical elevation (z).
 */

import { BTN } from "./input.js";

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
    this.projectiles = [];
    this.particles = [];
    this.popups = [];
    this._nextId = 1;
  }

  floorY(y, pad = 4) {
    return Math.max(this.playTop + pad, Math.min(this.playBottom - pad, y));
  }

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
      power: opts.power ?? 50,
      maxPower: 100,
      speedX: opts.speedX ?? 1.85,
      speedY: opts.speedY ?? 1.15,
      jumpVel: opts.jumpVel ?? 4.3,
      state: "idle", // idle | walk | dash | jump | jumpkick | attack | special | hurt | down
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
      if (--p.stateT <= 0) p.state = "idle";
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
      if (p.stateT <= 0 && p.z === 0 && p.floorT >= 36) {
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
      if (p.state === "jump" && (joyDown & BTN.Y)) {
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

    this.clampToCamera(p);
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
    const dmg = [10, 11, 14, 21, 15][step] || 10;

    for (const e of this.enemies) {
      if (e.hp <= 0 || e.state === "down" || e.invulnT > 0 || p.atkHitIds.has(e.id)) continue;
      if (Math.abs(e.x - hx) <= reach * 0.65 && Math.abs(e.y - p.y) <= 15) {
        p.atkHitIds.add(e.id);

        // Directional shield check
        if (e.shield && (Math.sign(p.x - e.x) || 1) === e.dir) {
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

  /** Lightweight flanking AI with sibling separation so enemies never stack on one pixel */
  updateEnemies(engine) {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.animT++;
      if (e.invulnT > 0) e.invulnT--;
      if (e.flashT > 0) e.flashT--;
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

      const target = this.players[0];
      if (!target) continue;

      const distX = target.x - e.x;
      e.dir = distX >= 0 ? 1 : -1;

      const desiredX = target.x + e.flankSide * 26;
      const desiredY = target.y + ((i % 3) - 1) * 5;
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
    }
  }

  spawnPopup(x, y, text, color = "#ffffff") {
    this.popups.push({ x, y, text, color, life: 36 });
  }

  updateCamera() {
    if (this.camLocked || this.players.length === 0) return;
    const leadX = Math.max(...this.players.map((p) => p.x));
    const targetCam = leadX - this.screenW * 0.42;
    if (targetCam > this.camX) {
      this.camX = Math.min(this.stageWidth - this.screenW, targetCam);
    }
  }
}
