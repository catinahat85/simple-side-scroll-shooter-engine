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
  KeyZ: BTN.Y, KeyJ: BTN.Y,
  KeyX: BTN.B, Space: BTN.B, KeyK: BTN.B,
  KeyC: BTN.A, KeyL: BTN.A, ShiftLeft: BTN.A,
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

    this._onKeyDown = (e) => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
        e.preventDefault();
      }
      this.keys[e.code] = true;
    };
    this._onKeyUp = (e) => {
      this.keys[e.code] = false;
    };

    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
  }

  destroy() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
  }

  /** Inject touch or network bitmask for a player slot (0-indexed). */
  setExternalMask(playerIndex, mask) {
    if (playerIndex >= 0 && playerIndex < this.maxPlayers) {
      this.externalMask[playerIndex] = mask & 0xffff;
    }
  }

  /** Poll keyboard + Gamepad API once per 60Hz tick. */
  poll() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];

    for (let pi = 0; pi < this.maxPlayers; pi++) {
      this.prev[pi] = this.curr[pi];
      let mask = this.externalMask[pi];

      // Keyboard mapping
      const km = this.keyMaps[pi];
      if (km) {
        for (const code in km) {
          if (this.keys[code]) mask |= km[code];
        }
      }

      // Standard Gamepad API mapping
      const gp = pads[pi];
      if (gp && gp.connected) {
        const axX = gp.axes[0] || 0;
        const axY = gp.axes[1] || 0;
        if (axX < -0.35 || gp.buttons[14]?.pressed) mask |= BTN.LEFT;
        if (axX > 0.35 || gp.buttons[15]?.pressed) mask |= BTN.RIGHT;
        if (axY < -0.35 || gp.buttons[12]?.pressed) mask |= BTN.UP;
        if (axY > 0.35 || gp.buttons[13]?.pressed) mask |= BTN.DOWN;
        if (gp.buttons[0]?.pressed) mask |= BTN.B; // A / Cross -> Jump
        if (gp.buttons[2]?.pressed) mask |= BTN.Y; // X / Square -> Attack
        if (gp.buttons[1]?.pressed) mask |= BTN.A; // B / Circle -> Special
        if (gp.buttons[3]?.pressed) mask |= BTN.X; // Y / Triangle -> Alt
        if (gp.buttons[9]?.pressed) mask |= BTN.START;
        if (gp.buttons[8]?.pressed) mask |= BTN.SELECT;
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
