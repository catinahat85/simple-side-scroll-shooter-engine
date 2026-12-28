/**
 * S-Squared 2.5D Beat-'Em-Up Physics, Movement & Hit Detection
 * Entities exist on an (x, y) ground plane with vertical elevation (z).
 */

import { BTN } from "./input.js";

const SHOT_GAP = 40;    // ticks between two enemies taking aim
const SHOT_REST = 150;  // ticks before the same enemy may shoot again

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
    this._shotGap = 0;
  }

  floorY(y, pad = 4) {
    return Math.max(this.playTop + pad, Math.min(this.playBottom - pad, y));
  }

  /**
   * Enemy options: dmg, windup (ticks of warning before a swing), and for shooters ranged: true
   * with standoff, shotRange, shotSpeed and shotColor.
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
      power: opts.power ?? 50,
      maxPower: 100,
      speedX: opts.speedX ?? 1.85,
      speedY: opts.speedY ?? 1.15,
      jumpVel: opts.jumpVel ?? 4.3,
      state: "idle", // idle | walk | dash | jump | jumpkick | windup | attack | special | hurt | down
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

  /**
   * Hurt a player. Returns false when the hit is ignored (already out, invulnerable, or mid-special).
   * At 0 HP the player stays down until your game restores p.hp.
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

    if (p.hp <= 0 || knockdown) {
      p.state = "down";
      p.stateT = 30;
      p.floorT = 0;
      p.launchB = 0;
      p.vx = knockDir * 2.3;
      p.vz = p.hp <= 0 ? 2.8 : 2.4;
      p.invulnT = 50;
    } else {
      p.state = "hurt";
      p.stateT = 14;
      p.vx = knockDir * 1.3;
      p.invulnT = 26;
    }
    return true;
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

      if (e.state === "windup" || e.state === "attack") {
        this._updateAttack(e, engine);
        continue;
      }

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
      this._tryAttack(e, target);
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
