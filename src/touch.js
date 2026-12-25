/**
 * S-Squared On-Screen Touch Controls
 * Optional 8-way D-pad and SNES-style button cluster that feeds InputManager.
 * Visible while touch is the active device, hidden once a keyboard or gamepad is used.
 */

import { BTN } from "./input.js";

const STYLE_ID = "s2-touch-style";
const CSS = `
.s2-touch { position: fixed; inset: 0; z-index: 1000; pointer-events: none;
  --s2-size: clamp(120px, 40vmin, 168px);
  font: 700 11px ui-monospace, Menlo, monospace; color: #fff;
  -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.s2-touch[hidden] { display: none; }
.s2-touch * { box-sizing: border-box; }
.s2-side { position: absolute; bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  display: flex; flex-direction: column; align-items: center; gap: 14px; }
.s2-left { left: calc(12px + env(safe-area-inset-left, 0px)); }
.s2-right { right: calc(12px + env(safe-area-inset-right, 0px)); }
.s2-extras { display: flex; gap: 10px; }
.s2-pad, .s2-cluster, .s2-pill { position: relative; pointer-events: auto; touch-action: none; }
.s2-pad, .s2-cluster { width: var(--s2-size); height: var(--s2-size); }
.s2-pad { border-radius: 50%; background: rgba(15, 23, 42, .35); }
.s2-arm, .s2-btn, .s2-pill { display: flex; align-items: center; justify-content: center;
  background: rgba(148, 163, 184, .35); border: 1px solid rgba(255, 255, 255, .45); }
.s2-arm { position: absolute; width: 32%; height: 32%; border-radius: 8px; }
.s2-btn { position: absolute; width: 38%; height: 38%; border-radius: 50%; }
.s2-n { left: 50%; top: 0; transform: translateX(-50%); }
.s2-s { left: 50%; bottom: 0; transform: translateX(-50%); }
.s2-w { left: 0; top: 50%; transform: translateY(-50%); }
.s2-e { right: 0; top: 50%; transform: translateY(-50%); }
.s2-pill { min-width: 56px; height: 36px; padding: 0 12px; border-radius: 18px; }
.s2-on { background: rgba(255, 0, 128, .75); }
`;

const DIRS = [["UP", "n", "▲\uFE0E"], ["DOWN", "s", "▼\uFE0E"], ["LEFT", "w", "◀\uFE0E"], ["RIGHT", "e", "▶\uFE0E"]];
const FACE = { X: "n", B: "s", Y: "w", A: "e" };
const LEFT_EXTRAS = ["L", "SELECT", "BACK"];
const RIGHT_EXTRAS = ["START", "R"];

const DEAD_ZONE = 0.12;  // fraction of the pad width
const DIAGONAL = 0.414;  // tan(22.5deg), splits the pad into 8 equal sectors
const REACH = 1.4;       // button radii, so a thumb between two buttons presses both

export class TouchControls {
  /**
   * @param {InputManager} input
   * @param {object} [options]
   * @param {number} [options.player=0] Player slot to drive (0-indexed).
   * @param {string[]} [options.buttons] BTN names to show. The D-pad always shows.
   * @param {Object<string,string>} [options.labels] Button text by BTN name, e.g. { B: "JUMP" }.
   * @param {HTMLElement} [options.parent=document.body]
   */
  constructor(input, options = {}) {
    this.input = input;
    this.player = options.player || 0;
    this.buttons = options.buttons || ["Y", "B", "A", "X", "SELECT", "START"];
    this.labels = options.labels || {};
    this.pointers = new Map(); // pointerId -> bitmask
    this.elements = new Map(); // BTN name -> element

    for (const name of this.buttons) {
      if (!FACE[name] && !LEFT_EXTRAS.includes(name) && !RIGHT_EXTRAS.includes(name)) {
        throw new Error(`TouchControls: unknown button "${name}"`);
      }
    }

    this._build(options.parent || document.body);

    this._release = () => {
      this.pointers.clear();
      this._sync();
    };
    this._onAnyPointer = (e) => {
      if (e.pointerType === "touch") input.setActiveDevice("touch");
    };
    window.addEventListener("pointerdown", this._onAnyPointer, true);
    window.addEventListener("blur", this._release);
    document.addEventListener("visibilitychange", this._release);

    this._offDevice = input.onDeviceChange((device) => this._setVisible(device === "touch"));
    this._setVisible(input.activeDevice === "touch");
  }

  get visible() { return !this.root.hidden; }

  destroy() {
    this._release();
    this._offDevice();
    window.removeEventListener("pointerdown", this._onAnyPointer, true);
    window.removeEventListener("blur", this._release);
    document.removeEventListener("visibilitychange", this._release);
    this.root.remove();
  }

  _setVisible(on) {
    this.root.hidden = !on;
    if (!on) this._release();
  }

  _build(parent) {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }

    const el = (cls, host, text = "") => {
      const node = document.createElement("div");
      node.className = cls;
      node.textContent = text;
      host.appendChild(node);
      return node;
    };
    const label = (name) => this.labels[name] ?? name;

    this.root = document.createElement("div");
    this.root.className = "s2-touch";
    this.root.setAttribute("aria-hidden", "true");

    const left = el("s2-side s2-left", this.root);
    const right = el("s2-side s2-right", this.root);

    for (const [side, names] of [[left, LEFT_EXTRAS], [right, RIGHT_EXTRAS]]) {
      const row = el("s2-extras", side);
      for (const name of names) {
        if (!this.buttons.includes(name)) continue;
        const pill = el("s2-pill", row, label(name));
        this.elements.set(name, pill);
        this._bind(pill, () => BTN[name]);
      }
    }

    const pad = el("s2-pad", left);
    for (const [name, pos, arrow] of DIRS) {
      this.elements.set(name, el(`s2-arm s2-${pos}`, pad, arrow));
    }
    this._bind(pad, (e) => this._padMask(pad, e));

    const face = this.buttons.filter((name) => FACE[name]);
    if (face.length) {
      const cluster = el("s2-cluster", right);
      for (const name of face) {
        this.elements.set(name, el(`s2-btn s2-${FACE[name]}`, cluster, label(name)));
      }
      this._bind(cluster, (e) => this._clusterMask(face, e));
    }

    parent.appendChild(this.root);
  }

  /** Track every finger that lands on a zone until it lifts, even if it slides off. */
  _bind(zone, maskAt) {
    const update = (e) => {
      this.pointers.set(e.pointerId, maskAt(e));
      this._sync();
    };
    const end = (e) => {
      if (this.pointers.delete(e.pointerId)) this._sync();
    };
    zone.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      zone.setPointerCapture(e.pointerId);
      update(e);
    });
    zone.addEventListener("pointermove", (e) => {
      if (this.pointers.has(e.pointerId)) update(e);
    });
    zone.addEventListener("pointerup", end);
    zone.addEventListener("pointercancel", end);
    zone.addEventListener("lostpointercapture", end);
    zone.addEventListener("contextmenu", (e) => e.preventDefault());
    // Stops iOS double-tap zoom and the text magnifier.
    zone.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
  }

  _padMask(pad, e) {
    const r = pad.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) < r.width * DEAD_ZONE) return 0;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    let mask = 0;
    if (ax > ay * DIAGONAL) mask |= dx < 0 ? BTN.LEFT : BTN.RIGHT;
    if (ay > ax * DIAGONAL) mask |= dy < 0 ? BTN.UP : BTN.DOWN;
    return mask;
  }

  _clusterMask(names, e) {
    let mask = 0;
    for (const name of names) {
      const r = this.elements.get(name).getBoundingClientRect();
      const dist = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      if (dist <= (r.width / 2) * REACH) mask |= BTN[name];
    }
    return mask;
  }

  _sync() {
    let mask = 0;
    for (const m of this.pointers.values()) mask |= m;
    this.input.setExternalMask(this.player, mask);
    for (const [name, node] of this.elements) {
      node.classList.toggle("s2-on", (mask & BTN[name]) !== 0);
    }
  }
}
