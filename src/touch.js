/**
 * S-Squared On-Screen Touch Controls
 * Floating thumb stick on the left, round action buttons on the right, feeding InputManager.
 * Visible while touch is the active device, hidden once a keyboard or gamepad is used.
 *
 * Landscape: positions are in 1920x1080 units on a centered 16:9 stage, so the controls sit in the
 * side bars around a full-height 256x224 picture.
 * Portrait: the same controls move to a panel along the bottom of the screen.
 */

import { BTN } from "./input.js";

const STYLE_ID = "s2-touch-style";
const CSS = `
.s2-touch { position: fixed; inset: 0; z-index: 1000; pointer-events: none; overflow: hidden; }
.s2-touch[hidden] { display: none; }
.s2-touch div { position: absolute; box-sizing: border-box; border-radius: 50%;
  transform: translate(-50%, -50%); }
.s2-base { background: rgba(255, 255, 255, .28); border: solid rgba(255, 255, 255, .5); }
.s2-knob { background: rgba(224, 251, 252, .75); }
.s2-btn { display: flex; align-items: center; justify-content: center;
  background: var(--s2-off); border: solid rgba(255, 255, 255, .9); color: rgba(255, 255, 255, .9);
  font-family: ui-monospace, Menlo, monospace; font-weight: 700; white-space: nowrap; }
.s2-touch .s2-on { background: var(--s2-held); transform: translate(-50%, -50%) scale(.93); }
`;

const GREY = "#adb5bd";
const FIXED = {
  Y:      { x: 1672, y: 900, r: 82, color: "#e63946" },
  B:      { x: 1832, y: 800, r: 78, color: "#3a86ff" },
  START:  { x: 1748, y: 110, r: 62, color: GREY },
  BACK:   { x: 1748, y: 260, r: 55, color: GREY },
  SELECT: { x: 1748, y: 390, r: 48, color: GREY },
};
// The remaining buttons fill these slots in the order A, X, L, R, so there are no gaps.
const FLEX = ["A", "X", "L", "R"];
const SLOTS = [
  { x: 1690, y: 720, r: 70, color: "#ffd60a" },
  { x: 1840, y: 630, r: 50, color: "#8d99ae" },
  { x: 1720, y: 570, r: 50, color: "#8d99ae" },
  { x: 1840, y: 500, r: 50, color: "#8d99ae" },
];
const DEFAULT_LABELS = { Y: "ATK", B: "JUMP", A: "SPC", L: "EMOTE" };

const STAGE_W = 1920;
const STAGE_H = 1080;
const STICK_ZONE = 620;     // a thumb left of this starts the stick
const ACTION_X = 1577;      // right side bar: a near miss here presses the nearest button
const ACTION_Y = 420;

const PORTRAIT_W = 720;     // units across the screen in portrait
const PORTRAIT_PANEL = 640; // height of the portrait control panel
const PORTRAIT_MENU = {     // distance from the left and bottom edges
  START: { x: 92, up: 500 }, BACK: { x: 230, up: 500 }, SELECT: { x: 345, up: 500 },
};

const STICK = { x: 172, y: 800, r: 130, knob: 58, travel: 90 };
const DEAD_ZONE = 34;
const TRAIL = 110;          // the base follows a thumb that drags further than this
const REACH = 1.35;         // button radii that count as a hit
const BORDER = 5;

// Page UI that keeps its own taps.
const PAGE_UI = "button, a[href], input, select, textarea, label, summary, [contenteditable], [data-s2-ignore]";

export class TouchControls {
  /**
   * @param {InputManager} input
   * @param {object} [options]
   * @param {number} [options.player=0] Player slot to drive (0-indexed).
   * @param {string[]} [options.buttons] BTN names to show. The stick always shows.
   * @param {Object<string,string>} [options.labels] Button text by BTN name, e.g. { B: "JUMP" }.
   * @param {() => boolean} [options.tapToStart] Return true (e.g. in menus) to make a tap
   *   anywhere outside the controls press START.
   * @param {HTMLElement} [options.parent=document.body]
   */
  constructor(input, options = {}) {
    this.input = input;
    this.player = options.player || 0;
    this.buttons = options.buttons || ["Y", "B", "A", "L", "START", "BACK"];
    this.labels = { ...DEFAULT_LABELS, ...options.labels };
    this.tapToStart = options.tapToStart || (() => false);
    this.touches = new Map();  // touch id -> { kind: "stick", ox, oy, x, y } or { kind: "btn", btn }
    this.controls = [];        // { name, x, y, r, color, el }, x and y in current layout units
    this.view = { unit: 1, left: 0, top: 0, portrait: false, height: STAGE_H };

    for (const name of this.buttons) {
      if (!FIXED[name] && !FLEX.includes(name)) {
        throw new Error(`TouchControls: unknown button "${name}"`);
      }
    }

    this._build(options.parent || document.body);

    this._release = () => {
      this.touches.clear();
      this._sync();
    };
    this._onStart = (e) => this._touchStart(e);
    this._onMove = (e) => this._touchMove(e);
    this._onEnd = (e) => this._touchEnd(e);
    this._onResize = () => { if (this.visible) this._layout(); };

    window.addEventListener("touchstart", this._onStart, { passive: false });
    window.addEventListener("touchmove", this._onMove, { passive: false });
    window.addEventListener("touchend", this._onEnd, { passive: false });
    window.addEventListener("touchcancel", this._onEnd, { passive: false });
    window.addEventListener("resize", this._onResize);
    window.addEventListener("blur", this._release);
    document.addEventListener("visibilitychange", this._release);

    this._offDevice = input.onDeviceChange((device) => this._setVisible(device === "touch"));
    this._setVisible(input.activeDevice === "touch");
  }

  get visible() { return !this.root.hidden; }

  destroy() {
    this._release();
    this._offDevice();
    window.removeEventListener("touchstart", this._onStart);
    window.removeEventListener("touchmove", this._onMove);
    window.removeEventListener("touchend", this._onEnd);
    window.removeEventListener("touchcancel", this._onEnd);
    window.removeEventListener("resize", this._onResize);
    window.removeEventListener("blur", this._release);
    document.removeEventListener("visibilitychange", this._release);
    this.root.remove();
  }

  _setVisible(on) {
    this.root.hidden = !on;
    if (on) this._layout();
    else this._release();
  }

  _build(parent) {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }

    this.root = document.createElement("div");
    this.root.className = "s2-touch";
    this.root.setAttribute("aria-hidden", "true");

    const el = (cls, text = "") => {
      const node = document.createElement("div");
      node.className = cls;
      node.textContent = text;
      this.root.appendChild(node);
      return node;
    };

    this.base = el("s2-base");
    this.knob = el("s2-knob");

    const flex = FLEX.filter((name) => this.buttons.includes(name));
    for (const name of new Set(this.buttons)) {
      const spot = FIXED[name] || SLOTS[flex.indexOf(name)];
      const node = el("s2-btn", this.labels[name] ?? name);
      node.style.setProperty("--s2-off", spot.color + "80");
      node.style.setProperty("--s2-held", spot.color + "f2");
      this.controls.push({ name, spot, x: spot.x, y: spot.y, r: spot.r, el: node });
    }

    parent.appendChild(this.root);
  }

  /** Fit the controls to the viewport. Any held touch is dropped because its position is stale. */
  _layout() {
    const { width, height } = this.root.getBoundingClientRect();
    if (!width || !height) return;
    const portrait = height > width;
    const unit = portrait ? width / PORTRAIT_W : Math.min(width / STAGE_W, height / STAGE_H);
    this.view = {
      unit,
      portrait,
      left: portrait ? 0 : (width - STAGE_W * unit) / 2,
      top: portrait ? 0 : (height - STAGE_H * unit) / 2,
      height: height / unit,
    };

    this.home = { x: STICK.x, y: portrait ? this.view.height - (STAGE_H - STICK.y) : STICK.y };
    for (const c of this.controls) {
      const menu = portrait && PORTRAIT_MENU[c.name];
      if (menu) {
        c.x = menu.x;
        c.y = this.view.height - menu.up;
      } else {
        c.x = portrait ? PORTRAIT_W - (STAGE_W - c.spot.x) : c.spot.x;
        c.y = portrait ? this.view.height - (STAGE_H - c.spot.y) : c.spot.y;
      }
      this._place(c.el, c.x, c.y, c.r);
      c.el.style.borderWidth = `${BORDER * unit}px`;
      c.el.style.fontSize = `${c.r * 0.42 * unit}px`;
    }
    this.base.style.borderWidth = `${BORDER * unit}px`;
    this._release();
  }

  _place(node, x, y, r) {
    const { unit, left, top } = this.view;
    node.style.left = `${left + x * unit}px`;
    node.style.top = `${top + y * unit}px`;
    node.style.width = node.style.height = `${r * 2 * unit}px`;
  }

  _point(touch) {
    const { unit, left, top } = this.view;
    return { x: (touch.clientX - left) / unit, y: (touch.clientY - top) / unit };
  }

  _inStickZone(p) {
    const { portrait, height } = this.view;
    return portrait ? p.x < PORTRAIT_W / 2 && p.y > height - PORTRAIT_PANEL : p.x < STICK_ZONE;
  }

  _inActionZone(p) {
    const { portrait, height } = this.view;
    return portrait
      ? p.x >= PORTRAIT_W / 2 && p.y > height - PORTRAIT_PANEL
      : p.x >= ACTION_X && p.y > ACTION_Y;
  }

  /** Nearest button, with distance measured in that button's radii. */
  _nearest(p) {
    let btn = null;
    let dist = Infinity;
    for (const c of this.controls) {
      const d = Math.hypot(p.x - c.x, p.y - c.y) / c.r;
      if (d < dist) { dist = d; btn = c; }
    }
    return { btn, dist };
  }

  _claim(p) {
    const { btn, dist } = this._nearest(p);
    if (btn && dist < REACH) return { kind: "btn", btn };
    const stickHeld = [...this.touches.values()].some((t) => t.kind === "stick");
    if (!stickHeld && this._inStickZone(p)) return { kind: "stick", ox: p.x, oy: p.y, x: p.x, y: p.y };
    if (btn && this._inActionZone(p)) return { kind: "btn", btn };
    return null;
  }

  _touchStart(e) {
    if (e.target.closest?.(PAGE_UI)) return;
    this.input.setActiveDevice("touch"); // shows the controls, so the first touch already counts
    let tapped = false;
    for (const ct of e.changedTouches) {
      const t = this._claim(this._point(ct));
      if (t) this.touches.set(ct.identifier, t);
      else if (this.tapToStart()) tapped = true;
      else continue;
      e.preventDefault(); // no scroll, double-tap zoom, or text magnifier
    }
    this._sync();
    if (tapped) {
      // InputManager keeps the press until the next poll().
      this.input.setExternalMask(this.player, this._mask() | BTN.START);
      this.input.setExternalMask(this.player, this._mask());
    }
  }

  _touchMove(e) {
    let changed = false;
    for (const ct of e.changedTouches) {
      const t = this.touches.get(ct.identifier);
      if (!t) continue;
      changed = true;
      const p = this._point(ct);
      if (t.kind === "stick") {
        t.x = p.x;
        t.y = p.y;
        // The base trails the thumb, so reversing direction never needs a long drag back.
        const dx = t.x - t.ox;
        const dy = t.y - t.oy;
        const d = Math.hypot(dx, dy);
        if (d > TRAIL) {
          t.ox = t.x - (dx / d) * TRAIL;
          t.oy = t.y - (dy / d) * TRAIL;
        }
      } else {
        // Slide between buttons without lifting.
        const { btn, dist } = this._nearest(p);
        if (dist < 1) t.btn = btn;
      }
    }
    if (!changed) return;
    if (e.cancelable) e.preventDefault();
    this._sync();
  }

  _touchEnd(e) {
    let changed = false;
    for (const ct of e.changedTouches) {
      if (this.touches.delete(ct.identifier)) changed = true;
    }
    if (!changed) return;
    if (e.cancelable) e.preventDefault();
    this._sync();
  }

  _mask() {
    let mask = 0;
    for (const t of this.touches.values()) {
      if (t.kind === "btn") {
        mask |= BTN[t.btn.name];
        continue;
      }
      const dx = t.x - t.ox;
      const dy = t.y - t.oy;
      if (dx < -DEAD_ZONE) mask |= BTN.LEFT;
      if (dx > DEAD_ZONE) mask |= BTN.RIGHT;
      if (dy < -DEAD_ZONE) mask |= BTN.UP;
      if (dy > DEAD_ZONE) mask |= BTN.DOWN;
    }
    return mask;
  }

  _sync() {
    const mask = this._mask();
    this.input.setExternalMask(this.player, mask);
    for (const c of this.controls) c.el.classList.toggle("s2-on", (mask & BTN[c.name]) !== 0);

    if (!this.home) return;
    const stick = [...this.touches.values()].find((t) => t.kind === "stick");
    const bx = stick ? stick.ox : this.home.x;
    const by = stick ? stick.oy : this.home.y;
    let kx = bx;
    let ky = by;
    if (stick) {
      const dx = stick.x - bx;
      const dy = stick.y - by;
      const k = Math.min(1, STICK.travel / (Math.hypot(dx, dy) || 1));
      kx += dx * k;
      ky += dy * k;
    }
    this._place(this.base, bx, by, STICK.r);
    this._place(this.knob, kx, ky, STICK.knob);
  }
}
