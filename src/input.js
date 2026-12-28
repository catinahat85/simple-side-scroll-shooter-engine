/**
 * S-Squared 16-Bit Input System
 * Packs keyboard, Gamepad API, and virtual touch inputs into SNES-style 16-bit integer bitmasks.
 */

export const BTN = Object.freeze({
  B:      0x8000, // Jump
  Y:      0x4000, // Attack / Shoot / Pickup
  SELECT: 0x2000,
  START:  0x1000,
  UP:     0x0800,
  DOWN:   0x0400,
  LEFT:   0x0200,
  RIGHT:  0x0100,
  A:      0x0080, // Special / Swap weapon
  X:      0x0040, // Special / Alt action
  L:      0x0020,
  R:      0x0010,
  BACK:   0x0008,
});

const DEFAULT_P1_KEYS = {
  ArrowUp: BTN.UP, KeyW: BTN.UP,
  ArrowDown: BTN.DOWN, KeyS: BTN.DOWN,
  ArrowLeft: BTN.LEFT, KeyA: BTN.LEFT,
  ArrowRight: BTN.RIGHT, KeyD: BTN.RIGHT,
  KeyZ: BTN.Y,
  KeyX: BTN.B, Space: BTN.B,
  KeyC: BTN.A, ShiftLeft: BTN.A,
  KeyV: BTN.X,
  Enter: BTN.START,
  Escape: BTN.BACK, Backspace: BTN.BACK,
  Tab: BTN.SELECT,
};

const DEFAULT_P2_KEYS = {
  KeyI: BTN.UP,
  KeyK: BTN.DOWN,
  KeyJ: BTN.LEFT,
  KeyL: BTN.RIGHT,
  KeyU: BTN.Y,
  KeyO: BTN.B,
  KeyP: BTN.A,
};

/** True when a key press belongs to a form field on the page, not to the game. */
function isTyping(e) {
  const el = e.target;
  return !!el && (el.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName));
}

export class InputManager {
  constructor(options = {}) {
    this.maxPlayers = options.maxPlayers || 4;
    this.keyMaps = options.keyMaps || [DEFAULT_P1_KEYS, DEFAULT_P2_KEYS];
    this.keys = Object.create(null);

    this.curr = new Uint16Array(this.maxPlayers);
    this.prev = new Uint16Array(this.maxPlayers);
    this.down = new Uint16Array(this.maxPlayers);
    this.up = new Uint16Array(this.maxPlayers);
    this.externalMask = new Uint16Array(this.maxPlayers);
    this.externalTaps = new Uint16Array(this.maxPlayers); // presses not yet seen by poll()

    this._remote = new Array(this.maxPlayers).fill(false);

    /** Device used most recently: "keyboard", "gamepad", or "touch". */
    this.activeDevice = window.matchMedia?.("(pointer: coarse)").matches ? "touch" : "keyboard";
    this._deviceListeners = new Set();

    this._onKeyDown = (e) => {
      if (isTyping(e)) return;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
        e.preventDefault();
      }
      this.keys[e.code] = true;
      if (this.keyMaps.some((km) => km && e.code in km)) this.setActiveDevice("keyboard");
    };
    this._onKeyUp = (e) => {
      this.keys[e.code] = false;
    };
    // The browser never sends the key-up when the window loses focus.
    this._releaseKeys = () => { this.keys = Object.create(null); };
    this._onVisibility = () => { if (document.hidden) this._releaseKeys(); };

    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("blur", this._releaseKeys);
    document.addEventListener("visibilitychange", this._onVisibility);
  }

  destroy() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("blur", this._releaseKeys);
    document.removeEventListener("visibilitychange", this._onVisibility);
  }

  setActiveDevice(device) {
    if (device === this.activeDevice) return;
    this.activeDevice = device;
    for (const fn of this._deviceListeners) fn(device);
  }

  /** Call fn(device) whenever the active device changes. Returns an unsubscribe function. */
  onDeviceChange(fn) {
    this._deviceListeners.add(fn);
    return () => this._deviceListeners.delete(fn);
  }

  /** Inject touch or network bitmask for a player slot (0-indexed). */
  setExternalMask(playerIndex, mask) {
    if (playerIndex >= 0 && playerIndex < this.maxPlayers) {
      this.externalTaps[playerIndex] |= mask & ~this.externalMask[playerIndex];
      this.externalMask[playerIndex] = mask & 0xffff;
    }
  }

  /**
   * Mark a slot as played over the network. It then listens only to setExternalMask(), so a second
   * gamepad or the player 2 keys on this machine can't move a guest's fighter.
   */
  setRemote(playerIndex, on = true) {
    if (playerIndex < 0 || playerIndex >= this.maxPlayers || this._remote[playerIndex] === on) return;
    this._remote[playerIndex] = on;
    this.externalMask[playerIndex] = 0;
    this.externalTaps[playerIndex] = 0;
  }

  /** Poll keyboard + Gamepad API once per 60Hz tick. */
  poll() {
    // Connected pads fill the player slots in order. The browser's own index can have gaps.
    const pads = Array.from(navigator.getGamepads?.() ?? []).filter((gp) => gp && gp.connected);

    for (let pi = 0; pi < this.maxPlayers; pi++) {
      this.prev[pi] = this.curr[pi];
      // Include taps that started and ended between two polls.
      let mask = this.externalMask[pi] | this.externalTaps[pi];
      this.externalTaps[pi] = 0;

      // Keyboard mapping
      const km = this._remote[pi] ? null : this.keyMaps[pi];
      if (km) {
        for (const code in km) {
          if (this.keys[code]) mask |= km[code];
        }
      }

      // Standard Gamepad API mapping
      const gp = this._remote[pi] ? null : pads[pi];
      if (gp) {
        let padMask = 0;
        const axX = gp.axes[0] || 0;
        const axY = gp.axes[1] || 0;
        if (axX < -0.35 || gp.buttons[14]?.pressed) padMask |= BTN.LEFT;
        if (axX > 0.35 || gp.buttons[15]?.pressed) padMask |= BTN.RIGHT;
        if (axY < -0.35 || gp.buttons[12]?.pressed) padMask |= BTN.UP;
        if (axY > 0.35 || gp.buttons[13]?.pressed) padMask |= BTN.DOWN;
        if (gp.buttons[0]?.pressed) padMask |= BTN.B; // A / Cross -> Jump
        if (gp.buttons[2]?.pressed) padMask |= BTN.Y; // X / Square -> Attack
        if (gp.buttons[1]?.pressed) padMask |= BTN.A; // B / Circle -> Special
        if (gp.buttons[3]?.pressed) padMask |= BTN.X; // Y / Triangle -> Alt
        if (gp.buttons[9]?.pressed) padMask |= BTN.START;
        if (gp.buttons[8]?.pressed) padMask |= BTN.SELECT;
        if (gp.buttons[4]?.pressed || gp.buttons[6]?.pressed) padMask |= BTN.L; // LB / LT
        if (gp.buttons[5]?.pressed || gp.buttons[7]?.pressed) padMask |= BTN.R; // RB / RT
        if (padMask) this.setActiveDevice("gamepad");
        mask |= padMask;
      }

      this.curr[pi] = mask;
      this.down[pi] = mask & ~this.prev[pi];
      this.up[pi] = ~mask & this.prev[pi];
    }
  }

  isHeld(pi, bit) { return (this.curr[pi] & bit) !== 0; }
  isPressed(pi, bit) { return (this.down[pi] & bit) !== 0; }
  isReleased(pi, bit) { return (this.up[pi] & bit) !== 0; }
  clearPressed(pi, bits) { this.down[pi] &= ~bits; }
}
