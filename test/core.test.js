import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { installDom, canvas } from "./helpers.js";
import { Engine } from "../src/engine.js";
import { InputManager, BTN } from "../src/input.js";
import { AudioEngine, SILENT_WAV } from "../src/audio.js";

let nav;
let frames;
beforeEach(() => {
  nav = installDom();
  frames = [];
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  globalThis.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
});

function runFrame(ts) {
  const due = frames;
  frames = [];
  due.forEach((f) => f?.(ts));
}

test("the loop survives errors in update and render", () => {
  const engine = new Engine({ canvas: canvas() });
  let updates = 0;
  let renders = 0;
  engine.setScene({
    update() { if (++updates === 1) throw new Error("update"); },
    render() { if (++renders === 2) throw new Error("render"); },
  });
  engine.start();
  let errors = 0;
  for (let i = 1; i <= 6; i++) { try { runFrame(i * 17); } catch { errors++; } }
  assert.equal(errors, 2);
  assert.ok(updates > 2);
  assert.ok(renders > 2);
  assert.equal(engine.ctx.calls.save, engine.ctx.calls.restore);
});

test("stop() inside update ends the loop", () => {
  const engine = new Engine({ canvas: canvas() });
  let updates = 0;
  engine.setScene({ update(e) { updates++; e.stop(); } });
  engine.start();
  for (let i = 1; i <= 5; i++) runFrame(i * 60);
  assert.equal(updates, 1);
});

const key = (code, el = { tagName: "BODY" }) => {
  const e = { code, target: el, prevented: false, preventDefault() { this.prevented = true; } };
  return e;
};

test("keys are released on blur and when the tab is hidden", () => {
  const input = new InputManager();
  window.fire("keydown", key("ArrowRight"));
  input.poll();
  assert.ok(input.isHeld(0, BTN.RIGHT));
  window.fire("blur");
  input.poll();
  assert.ok(!input.isHeld(0, BTN.RIGHT));

  window.fire("keydown", key("ArrowRight"));
  document.hidden = true;
  document.fire("visibilitychange");
  input.poll();
  assert.ok(!input.isHeld(0, BTN.RIGHT));

  input.destroy();
  assert.equal(window.count() + document.count(), 0);
});

test("typing in a form field does not reach the game", () => {
  const input = new InputManager();
  for (const el of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "DIV", isContentEditable: true }]) {
    const e = key("Space", el);
    window.fire("keydown", e);
    input.poll();
    assert.equal(e.prevented, false);
    assert.equal(input.curr[0], 0);
  }
});

test("connected gamepads fill player slots in order", () => {
  const pad = (i) => ({ connected: true, axes: [0, 0], buttons: Array.from({ length: 16 }, (_, b) => ({ pressed: b === i })) });
  const input = new InputManager();
  nav.pads = [null, pad(0), null, pad(2)];
  input.poll();
  assert.deepEqual([...input.curr], [BTN.B, BTN.Y, 0, 0]);
});

test("a remote slot ignores local keys and pads", () => {
  const input = new InputManager();
  const pad = (b) => ({ connected: true, axes: [0, 0], buttons: [{ pressed: b }] });
  nav.pads = [pad(false), pad(true)];
  window.fire("keydown", key("KeyU"));
  input.setRemote(1);
  input.setExternalMask(1, BTN.LEFT);
  input.poll();
  assert.equal(input.curr[1], BTN.LEFT);
  input.setRemote(1, false);
  input.poll();
  assert.equal(input.curr[1], BTN.B | BTN.Y);
});

test("a song step that throws is skipped", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const warn = t.mock.method(console, "warn", () => {});
  const audio = new AudioEngine();
  audio.ac = { state: "running", currentTime: 0 };
  const steps = [];
  audio.playSong({ bpm: 120, steps: 4, onStep(s) { steps.push(s); if (s === 1) throw new Error("bad"); } });
  for (let i = 0; i < 40; i++) { audio.ac.currentTime += 0.025; t.mock.timers.tick(25); }
  assert.deepEqual(steps.slice(0, 6), [0, 1, 2, 3, 0, 1]);
  assert.equal(warn.mock.callCount(), 1);
  audio.stopSong();
});

test("the iOS unlock clip is a valid WAV with samples", () => {
  const wav = Buffer.from(SILENT_WAV.split(",")[1], "base64");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.readUInt32LE(40), 2000);
  assert.equal(wav.length, 2044);
  assert.ok(wav.subarray(44).every((b) => b === 0x80));
});
