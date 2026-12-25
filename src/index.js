/**
 * S-Squared — Simple Side Scroll & Shooter Engine
 * Public entry point exporting all core engine modules.
 */

export { Engine } from "./engine.js";
export { InputManager, BTN } from "./input.js";
export { TouchControls } from "./touch.js";
export { BeatEmUpWorld } from "./beatemup.js";
export { SideScrollWorld, DEFAULT_WEAPONS } from "./sidescroll.js";
export { AudioEngine, mtof } from "./audio.js";
export { NetMultiplayer } from "./net.js";
