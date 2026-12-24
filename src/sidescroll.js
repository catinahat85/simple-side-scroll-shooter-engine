/**
 * S-Squared 2D Side-Scrolling Platformer & Run-and-Gun Shooter Physics
 * Features axis-separated tile AABB collision, one-way platforms, coyote time,
 * jump buffering, variable jump height, pushable crates, moving lifts, and 8-way shooting.
 */

import { BTN } from "./input.js";

export const DEFAULT_WEAPONS = {
  blaster: { name: "BLASTER", ammo: 90, cooldown: 6, speed: 5.6, dmg: 10, spread: 0.07, pellets: 1, gravity: 0, life: 50, color: "#ff9aa2" },
  shotgun: { name: "SHOTGUN", ammo: 18, cooldown: 26, speed: 4.8, dmg: 8, spread: 0.14, pellets: 5, gravity: 0, life: 22, recoil: 1.6, color: "#e0aaff" },
  flame:   { name: "FLAMER",  ammo: 80, cooldown: 5, speed: 4.2, dmg: 3, spread: 0.26, pellets: 1, gravity: 0.03, life: 28, color: "#fff3a0" },
};

export class SideScrollWorld {
  constructor(options = {}) {
    this.tileSize = options.tileSize || 16;
    this.cols = options.cols || 80;
    this.rows = options.rows || 14;
    this.screenW = options.screenW || 256;
    this.screenH = options.screenH || 224;
    this.gravity = options.gravity ?? 0.32;
    this.maxFall = options.maxFall ?? 6.5;

    // Tile grid: '.' empty, '#' solid wall/floor, '-' one-way platform
    this.map = Array.from({ length: this.rows }, () => Array(this.cols).fill("."));
    this.camX = 0;
    this.camY = 0;
    this.tickCount = 0;

    this.players = [];
    this.enemies = [];
    this.crates = [];
    this.lifts = [];
    this.springs = [];
    this.shots = [];
    this.popups = [];
  }

  fillTiles(x0, y0, x1, y1, ch) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (this.map[y] && x >= 0 && x < this.cols) this.map[y][x] = ch;
      }
    }
  }

  tileAt(tx, ty) {
    if (tx < 0 || tx >= this.cols || ty < 0 || ty >= this.rows) return ".";
    return this.map[ty][tx];
  }

  isSolidTile(ch) {
    return ch === "#";
  }

  isSolidAt(px, py) {
    return this.isSolidTile(this.tileAt(Math.floor(px / this.tileSize), Math.floor(py / this.tileSize)));
  }

  crateAt(l, r, t, b, skip = null) {
    return this.crates.find((c) => c !== skip && r > c.x && l < c.x + c.w && b > c.y && t < c.y + c.h);
  }

  createBody(opts = {}) {
    return {
      x: opts.x ?? 48,
      y: opts.y ?? 160,
      w: opts.w ?? 12,
      h: opts.h ?? 28,
      standH: opts.h ?? 28,
      duckH: opts.duckH ?? 16,
      vx: 0,
      vy: 0,
      dir: opts.dir ?? 1,
      hp: opts.hp ?? 100,
      maxHp: opts.hp ?? 100,
      topSpeed: opts.topSpeed ?? 2.1,
      jumpVel: opts.jumpVel ?? -6.3,
      onGround: false,
      landed: false,
      hitWall: 0,
      bumped: null,
      coyote: 0,
      jumpBuf: 0,
      dropT: 0,
      hurtT: 0,
      invulnT: 0,
      fireCd: 0,
      duck: false,
      onLift: null,
      weapons: opts.weapons || [{ key: "blaster", ammo: 90 }, { key: "shotgun", ammo: 18 }],
      ...opts,
    };
  }

  /** Axis-separated 2D AABB tile, crate, and moving-lift resolver */
  moveBody(b, isPlayer = false) {
    const TS = this.tileSize;
    b.hitWall = 0;
    b.bumped = null;
    b.landed = false;

    if (b.onLift) {
      b.x += b.onLift.dx;
      b.y = b.onLift.y;
    }

    const hw = b.w / 2;

    // 1. Horizontal pass
    b.x += b.vx;
    const d = Math.sign(b.vx);
    if (d) {
      const edgeX = b.x + d * hw;
      let hit = false;
      for (let y = b.y - b.h + 1; ; y = Math.min(y + TS, b.y - 1)) {
        if (this.isSolidAt(edgeX, y)) hit = true;
        if (y >= b.y - 1) break;
      }
      if (hit) {
        b.x = d > 0
          ? Math.floor(edgeX / TS) * TS - hw - 0.01
          : (Math.floor(edgeX / TS) + 1) * TS + hw + 0.01;
        b.vx = 0;
        b.hitWall = d;
      }

      const crate = this.crateAt(b.x - hw, b.x + hw, b.y - b.h + 1, b.y - 1);
      if (crate) {
        if (isPlayer && b.onGround && !crate.locked) {
          this.pushCrate(crate, d * 0.9);
        }
        b.x = d > 0 ? crate.x - hw - 0.01 : crate.x + crate.w + hw + 0.01;
        b.vx *= 0.5;
        b.hitWall = d;
      }
    }

    // 2. Vertical pass
    const prevY = b.y;
    b.y += b.vy;
    const wasOnGround = b.onGround;
    const prevLift = b.onLift;
    b.onGround = false;
    b.onLift = null;

    if (b.vy < 0) {
      const topY = b.y - b.h;
      for (const ox of [0, -hw + 2, hw - 2]) {
        if (this.isSolidAt(b.x + ox, topY)) {
          b.bumped = [Math.floor((b.x + ox) / TS), Math.floor(topY / TS)];
          b.y = (Math.floor(topY / TS) + 1) * TS + b.h;
          b.vy = 0.5;
          break;
        }
      }
    } else {
      const row = Math.floor(b.y / TS);
      const tileTop = row * TS;
      for (const ox of [-hw + 1, 0, hw - 1]) {
        const ch = this.tileAt(Math.floor((b.x + ox) / TS), row);
        const oneWayHit = ch === "-" && prevY <= tileTop + 0.5 && !(b.dropT > 0);
        if (this.isSolidTile(ch) || oneWayHit) {
          b.y = tileTop;
          b.vy = 0;
          b.onGround = true;
          break;
        }
      }

      if (!b.onGround) {
        for (const c of this.crates) {
          if (b.x + hw > c.x + 1 && b.x - hw < c.x + c.w - 1 && prevY <= c.y + 2 && b.y >= c.y) {
            b.y = c.y;
            b.vy = 0;
            b.onGround = true;
            break;
          }
        }
      }

      if (!b.onGround && !(b.dropT > 0)) {
        for (const lift of this.lifts) {
          if (!lift.gone && b.x + hw > lift.x && b.x - hw < lift.x + lift.w &&
              (lift === prevLift || (prevY <= lift.y + 3 && b.y >= lift.y))) {
            b.y = lift.y;
            b.vy = 0;
            b.onGround = true;
            b.onLift = lift;
            break;
          }
        }
      }
    }

    if (b.dropT > 0) b.dropT--;
    if (b.onGround && !wasOnGround) b.landed = true;
  }

  pushCrate(c, dx) {
    const nx = c.x + dx;
    const ex = dx > 0 ? nx + c.w : nx;
    if (this.isSolidAt(ex, c.y + 2) || this.isSolidAt(ex, c.y + c.h - 2)) return;
    if (this.crateAt(nx, nx + c.w, c.y + 1, c.y + c.h - 1, c)) return;
    c.x = nx;
  }

  updateWorldObjects() {
    this.tickCount++;
    const TS = this.tileSize;

    for (const lift of this.lifts) {
      const oldX = lift.x;
      if (lift.kind === "h") {
        lift.x = lift.x0 + ((1 - Math.cos(this.tickCount * lift.speed)) / 2) * lift.range;
      } else if (lift.kind === "v") {
        lift.y = lift.y0 + ((1 - Math.cos(this.tickCount * lift.speed)) / 2) * lift.range;
      }
      lift.dx = lift.x - oldX;
    }

    for (const c of this.crates) {
      if (c.locked) continue;
      c.vy = Math.min(6, (c.vy || 0) + 0.35);
      c.y += c.vy;
      if (this.isSolidAt(c.x + 2, c.y + c.h) || this.isSolidAt(c.x + c.w - 2, c.y + c.h)) {
        c.y = Math.floor((c.y + c.h) / TS) * TS - c.h;
        c.vy = 0;
      }
    }
  }

  /** Compute 8-way aim vector for run-and-gun shooting */
  getAimVector(s, joyCurr) {
    const ax = (joyCurr & BTN.RIGHT ? 1 : 0) - (joyCurr & BTN.LEFT ? 1 : 0);
    if (joyCurr & BTN.UP) return ax ? [ax * 0.707, -0.707] : [0, -1];
    if ((joyCurr & BTN.DOWN) && !s.onGround) return ax ? [ax * 0.707, 0.707] : [0, 1];
    return [s.dir, 0];
  }

  fireWeapon(s, joyCurr, engine) {
    if (!s.weapons.length || s.fireCd > 0) return;
    const slot = s.weapons[0];
    const def = DEFAULT_WEAPONS[slot.key];
    if (!def) return;

    const [ax, ay] = this.getAimVector(s, joyCurr);
    const ox = s.x + ax * 14;
    const oy = s.y - (s.duck ? 10 : 19) + ay * 12;

    for (let i = 0; i < def.pellets; i++) {
      const offset = def.pellets > 1
        ? (i - (def.pellets - 1) / 2) * def.spread
        : (Math.random() - 0.5) * def.spread;
      const cos = Math.cos(offset);
      const sin = Math.sin(offset);
      const sp = def.speed + (def.pellets > 1 ? Math.random() * 0.8 : 0);
      this.shots.push({
        x: ox, y: oy,
        vx: (ax * cos - ay * sin) * sp,
        vy: (ay * cos + ax * sin) * sp,
        g: def.gravity,
        dmg: def.dmg,
        life: def.life,
        color: def.color,
        fromEnemy: false,
      });
    }

    if (def.recoil) {
      s.vx -= ax * def.recoil;
      if (engine) engine.shake(4, 2);
    }

    s.fireCd = def.cooldown;
    if (slot.ammo > 0) slot.ammo--;
  }

  updatePlayer(s, joyCurr, joyDown, engine) {
    if (s.hurtT > 0) s.hurtT--;
    if (s.invulnT > 0) s.invulnT--;
    if (s.fireCd > 0) s.fireCd--;

    const canControl = s.hurtT <= 0;
    s.duck = canControl && s.onGround && !!(joyCurr & BTN.DOWN) && !(joyCurr & (BTN.LEFT | BTN.RIGHT));
    s.h = s.duck ? s.duckH : s.standH;

    if (canControl) {
      const ax = (joyCurr & BTN.RIGHT ? 1 : 0) - (joyCurr & BTN.LEFT ? 1 : 0);
      if (ax && !s.duck) {
        const accel = (s.onGround ? 0.22 : 0.17) * (ax * s.vx < 0 ? 1.9 : 1);
        s.vx += ax * accel;
        s.dir = ax;
      } else {
        s.vx *= s.onGround ? 0.8 : 0.96;
      }
      s.vx = Math.max(-s.topSpeed, Math.min(s.topSpeed, s.vx));
      if (Math.abs(s.vx) < 0.05) s.vx = 0;

      // Jump buffer (7 frames) + drop through one-way platforms
      if (joyDown & BTN.B) s.jumpBuf = 7;
      if (s.jumpBuf > 0 && (joyCurr & BTN.DOWN) && s.onGround) {
        const solidBelow = [-5, 0, 5].some((o) => this.isSolidAt(s.x + o, s.y + 2));
        if (s.onLift || !solidBelow) {
          s.dropT = 10;
          s.jumpBuf = 0;
          s.onLift = null;
          s.y += 1;
          s.coyote = 0;
        }
      }

      // Coyote time jump execution
      if (s.jumpBuf > 0 && s.coyote > 0) {
        s.vy = s.jumpVel;
        s.jumpBuf = 0;
        s.coyote = 0;
        s.onLift = null;
        s.duck = false;
        s.h = s.standH;
      }

      // Variable jump height (short hop when releasing jump early)
      if (!(joyCurr & BTN.B) && s.vy < -2.6) {
        s.vy = -2.6;
      }

      // Swap weapon
      if ((joyDown & BTN.A) && s.weapons.length > 1) {
        s.weapons.push(s.weapons.shift());
      }

      // Hold attack to fire
      if (joyCurr & BTN.Y) {
        this.fireWeapon(s, joyCurr, engine);
      }
    }

    if (s.jumpBuf > 0) s.jumpBuf--;
    s.vy = Math.min(this.maxFall, s.vy + this.gravity);
    this.moveBody(s, true);

    if (s.onGround) s.coyote = 6;
    else if (s.coyote > 0) s.coyote--;

    // Springs
    for (const sp of this.springs) {
      if (s.vy >= 0 && Math.abs(s.x - sp.x) < 14 && s.y > sp.y - 12 && s.y <= sp.y + 2) {
        s.vy = sp.power || -9.5;
        s.onGround = false;
        s.onLift = null;
        s.coyote = 0;
      }
    }

    // Clamp to map bounds
    s.x = Math.max(8, Math.min(this.cols * this.tileSize - 8, s.x));
  }

  updateShots(engine) {
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const b = this.shots[i];
      b.x += b.vx;
      b.y += b.vy;
      b.vy += b.g;
      b.life--;

      let hit = false;
      if (!b.fromEnemy) {
        for (const f of this.enemies) {
          if (f.hp <= 0) continue;
          if (Math.abs(b.x - f.x) < f.w / 2 + 5 && b.y > f.y - f.h - 4 && b.y < f.y + 3) {
            f.hp -= b.dmg;
            f.flashT = 4;
            hit = true;
            if (f.hp <= 0 && engine) engine.hitstop(2);
            break;
          }
        }
      }

      if (this.isSolidAt(b.x, b.y) || b.x < this.camX - 12 || b.x > this.camX + this.screenW + 12) {
        hit = true;
      }

      if (hit || b.life <= 0) {
        this.shots.splice(i, 1);
      }
    }
  }

  updateCamera() {
    if (!this.players.length) return;
    const p = this.players[0];
    const maxCamX = Math.max(0, this.cols * this.tileSize - this.screenW);
    const maxCamY = Math.max(0, this.rows * this.tileSize - this.screenH);
    this.camX = Math.max(0, Math.min(maxCamX, p.x - this.screenW * 0.42));
    this.camY = Math.max(0, Math.min(maxCamY, p.y - this.screenH * 0.65));
  }
}
