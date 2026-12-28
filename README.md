<p align="center">
  <img src="assets/logo.png" alt="S-Squared logo" width="240">
</p>

# Simple Side Scroll & Shooter Engine (S-Squared)

A lightweight, zero-dependency vanilla JavaScript 2D/2.5D retro game engine extracted for building pixel-art beat-'em-ups, side-scrolling platformers, and run-and-gun shooters.

## Sample Games

Screenshots showing what you can build with the engine.

### Mayor of Pennsylvania: Naomi's Rescue

[Play it at bitc.party](https://bitc.party)

A 2.5D co-op beat-'em-up with boss fights, sprite art, and street hazards.

<p align="center">
  <img src="assets/screenshots/mayor-boss-fight.png" alt="Naomi and Oliver fighting the boss Pretzel Pete on a city street" width="48%">
  <img src="assets/screenshots/mayor-street-brawl.png" alt="Naomi running past traffic with Pretzel Pete and a suited enemy on either side" width="48%">
</p>

### Built-in demo

The 2D side-scroll and shooter mode from `demo/`, drawn with placeholder shapes.

<p align="center">
  <img src="assets/screenshots/demo-side-scroll.png" alt="Side-scroll demo with a player, crate, enemy, and platforms" width="70%">
</p>

## Core Architecture

- **Fixed 60Hz Timestep (`src/engine.js`)**: Accumulator-based `requestAnimationFrame` loop (`STEP = 1/60`) with virtual pixel-art buffer scaling (`256x224` default, nearest-neighbor), hitstop freeze frames, screen shake, and screen flash.
- **16-Bit Input Bitmask (`src/input.js`)**: Packs Keyboard, Gamepad API, and external touch/network inputs into SNES-style 16-bit integer bitmasks (`curr`, `prev`, `down`, `up`) for up to 4 players.
- **On-Screen Touch Controls (`src/touch.js`)**: Optional floating thumb stick and round action buttons with multi-touch, using the same layout as Mayor of Pennsylvania. Appears on touch devices and hides when the player uses a keyboard or gamepad.
- **2.5D Beat-'Em-Up Engine (`src/beatemup.js`)**:
  - Ground-plane `(x, y)` depth belt with vertical elevation `(z)` gravity and multi-bounce knockdowns.
  - 4-hit buffered ground combos, double-tap dashing, airborne jump kicks, and AoE specials.
  - Axis-aligned melee hitboxes with per-swing `Set` multi-hit prevention, directional shields, boss aerial guard reads, solid cylinder body-blocking, and flanking AI with sibling separation.
  - Enemies chase the nearest player, telegraph each attack, then strike or shoot. Shooters take turns.
  - Waves that lock the camera and grow with the player count, lives per player, and an eased co-op camera.
  - Pickups, throwables that stun, bombs, breakable weapons, and enemy drops.
- **2D Side-Scroll & Shooter Engine (`src/sidescroll.js`)**:
  - Axis-separated 2D tile-grid AABB collision (`#` solid tiles, `-` one-way platforms).
  - Coyote time, jump buffering, variable jump height, drop-through platforms, springs, moving lifts, and pushable falling crates.
  - 8-way aiming and configurable projectile weapons (blaster, spread shotgun with recoil, gravity-affected flamer).
- **16-Bit Web Audio Synth Engine (`src/audio.js`)**:
  - Zero-dependency procedural Web Audio API synthesizer with standard waveforms, 2-operator FM voices (Genesis YM2612 style), quantized sample-and-hold noise drums, dynamics limiter, iOS silent-switch unlock, and a lookahead 16th-note step sequencer.
- **Online 4-Player Multiplayer Transport (`src/net.js`)**:
  - Host-authoritative room/code lobby layer where guests transmit 16-bit input bitmasks over MQTT and the host streams canvas video + Web Audio over WebRTC (with automatic JPEG frame relay fallback).
  - Requires optional external open-source libraries [MQTT.js](https://github.com/mqttjs/MQTT.js) (MIT) and [PeerJS](https://github.com/peers/peerjs) (MIT) only if you use online multiplayer.

## Install

```bash
npm install s-squared-engine
```

The package ships plain ES modules for the browser, so use it with a bundler such as Vite, or with an import map.

```js
import { Engine, InputManager, SideScrollWorld } from "s-squared-engine";

const engine = new Engine({ width: 256, height: 224 });
const input = new InputManager();
const world = new SideScrollWorld({ cols: 60, rows: 14 });
world.fillTiles(0, 11, 59, 13, "#");

const player = world.createBody({ x: 40, y: 160 });
world.players.push(player);

engine.setScene({
  update(eng) {
    input.poll();
    world.updateWorldObjects();
    world.updatePlayer(player, input.curr[0], input.down[0], eng);
    world.updateShots(eng);
    world.updateCamera();
  },
  render(ctx) {
    ctx.fillStyle = "#162033";
    ctx.fillRect(0, 0, world.screenW, world.screenH);
    ctx.save();
    ctx.translate(-Math.round(world.camX), -Math.round(world.camY));
    ctx.fillStyle = "#334155";
    ctx.fillRect(0, 176, 960, 48);
    ctx.fillStyle = "#22c55e";
    ctx.fillRect(player.x - player.w / 2, player.y - player.h, player.w, player.h);
    for (const shot of world.shots) {
      ctx.fillStyle = shot.color;
      ctx.fillRect(shot.x - 2, shot.y - 2, 4, 4);
    }
    ctx.restore();
  },
});
engine.start();
```

The engine handles physics, input, and combat. Your scene draws everything.

## Known Gaps

Version 0.1.0 is an early release, and the API may change.

- `updateShots` does not check enemy shots against players.
- Weapons keep firing at zero ammo.
- Beat-'em-up special power does not refill on its own. Set `player.power` in your game code.
- Online multiplayer defaults to a public MQTT broker with 6-digit room codes. Pass your own `mqttUrl` in production.
- There are no TypeScript types yet.

## Run the Demo

Serve the repository with any static file server (ES modules require HTTP):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/demo/` to test both the **2D Side-Scroll & Shooter** mode and the **2.5D Beat-'Em-Up** mode.

The demo also runs on phones and tablets with on-screen controls.

## Controls

| Action | Player 1 keys | Player 2 keys | Gamepad (Xbox / PlayStation) |
| --- | --- | --- | --- |
| Move | Arrows or WASD | I J K L | Left stick or D-pad |
| Attack / Shoot (`Y`) | Z | U | X / Square |
| Jump (`B`) | X or Space | O | A / Cross |
| Special / Swap (`A`) | C or Left Shift | P | B / Circle |
| Alt (`X`) | V | | Y / Triangle |
| Shoulders (`L`, `R`) | | | LB or LT, RB or RT |
| Start / Select | Enter / Tab | | Start / Select |

### Touch controls

In landscape, the controls sit in the side bars. The demo shows three buttons, and the default set shows six.

<p align="center">
  <img src="assets/screenshots/touch-landscape-demo.png" alt="Demo in landscape with the thumb stick on the left and SHOOT, JUMP and SWAP on the right" width="48%">
  <img src="assets/screenshots/touch-landscape-full.png" alt="Default buttons in landscape with the stick pushed up and right and JUMP held" width="48%">
</p>

In portrait, the controls move to the bottom of the screen.

<p align="center">
  <img src="assets/screenshots/touch-portrait-demo.png" alt="Demo in portrait with the stick and SHOOT, JUMP and SWAP below the picture" width="30%">
  <img src="assets/screenshots/touch-portrait-full.png" alt="Default buttons in portrait with START and BACK above the stick" width="30%">
  <img src="assets/screenshots/touch-portrait-small.png" alt="Default buttons in portrait on a smaller phone" width="30%">
</p>

Add touch controls to your own game:

```js
import { InputManager, TouchControls } from "s-squared-engine";

const input = new InputManager();
new TouchControls(input, {
  buttons: ["Y", "B", "A", "START"], // any of Y B A X L R START SELECT BACK
  labels: { Y: "HIT", B: "JUMP" },
  tapToStart: () => inMenu, // optional: a tap outside the controls presses START
});
```

With no options, the buttons are ATK (`Y`), JUMP (`B`), SPC (`A`), EMOTE (`L`), START, and BACK. `TouchControls` drives player 1 by default. Pass `player` to choose another slot (0-indexed).

- The stick appears wherever the left thumb lands, and its base follows a long drag.
- A thumb can slide from one button to another without lifting. A near miss in the right side bar presses the nearest button.
- In portrait, the controls move to the bottom of the screen.
- Taps on links, buttons, and form fields still reach your page. Add `data-s2-ignore` to protect any other element, and give page UI a `z-index` above 1000 to draw it over the controls.

In landscape the controls expect a centered 16:9 stage with the picture at full height, which leaves them the side bars:

```css
canvas {
  position: fixed; inset: 0; margin: auto; object-fit: contain; touch-action: none;
  width: min(100vw, 100dvh * 16 / 9); height: min(100dvh, 100vw * 9 / 16);
}
```

## Beat-'Em-Up Enemies

```js
const world = new BeatEmUpWorld({ stageWidth: 800 });
const player = world.createFighter({ x: 64 });
world.players.push(player);
world.enemies.push(world.createFighter({ x: 180, hp: 50, dmg: 8 }));
world.enemies.push(world.createFighter({ x: 220, hp: 40, ranged: true }));

// Every tick
world.updatePlayer(player, input.curr[0], input.down[0], engine);
world.updateEnemies(engine);
world.updateProjectiles(engine); // needed when any enemy is ranged
```

- An enemy's `state` is `"windup"` before a swing or shot, so draw a warning then. `windup` sets its length in ticks.
- Players dodge by jumping, changing lanes, or hitting the enemy first. A boss strike knocks players down.
- Call `world.damagePlayer(player, dmg, knockDir, knockdown, engine)` for your own hazards.

### Waves and lives

```js
const world = new BeatEmUpWorld({
  stageWidth: 1200,
  onWaveClear: (index, isLast) => (isLast ? stageClear() : showGoArrow()),
  onLifeLost: (player) => { if (world.allOut()) showContinue(); },
});
world.players.push(world.createFighter({ x: 64, lives: 3 }));
world.setWaves([
  { x: 200, enemies: [{ hp: 40 }, { hp: 30, ranged: true }] },
  { x: 900, enemies: [{ hp: 200, isBoss: true }] },
]);

// Every tick, after the updates above
world.updateCamera();
world.updateWaves();
```

- The camera locks when it reaches a wave's `x` and unlocks when every enemy is gone. List waves from left to right.
- Each extra player adds 75% more enemies. Change the share with `foesPerPlayer`. Bosses and enemies with `noScale: true` are never copied.
- Co-op caps the enemies on screen at 5 plus 2 per player, and the rest wait their turn. Set `maxFoes` to change the cap.
- Losing all HP costs a life and refills HP. A player with no lives left stays down until you call `world.rejoin(player)`.

### Pickups, throwables and weapons

```js
const FOOD = { name: "NOODLES", hp: 30, score: 200 };
const BRICK = { kind: "throw", name: "BRICK" };
const BOMB = { kind: "throw", bomb: true, name: "BOMB" };
const BAT = { kind: "weapon", name: "BAT", hits: 5, dmgMult: 1.5 };

world.spawnPickup(BAT, 300, 180);
world.enemies.push(world.createFighter({ x: 200, hp: 40, drop: FOOD }));
world.enemies.push(world.createFighter({ x: 230, hp: 40, drop: () => (Math.random() < 0.3 ? BRICK : null) }));

// Every tick
world.updateItems(engine);
```

- Players walk over food and power items to collect them. `hp` heals and `power` fills the special meter.
- Attack grabs the throwable or weapon a player stands on. Attack again throws, on the ground or in the air.
- A thrown item does 21 damage by default, gets past shields, breaks a boss's guard, and stuns other enemies for 150 ticks. Change them with `dmgMult` and `stun`.
- A bomb takes 60% of max HP from every enemy nearby, bosses included. Change the share with `blast`.
- A weapon adds 50% melee damage and breaks after 5 hits. A player who takes a hit drops a held throwable but keeps the weapon.
- Draw from `world.pickups`, `world.thrown`, `player.holding` and `player.weapon`. Use `onPickup(player, item)` and `onExplode(x, y, item)` for score, sound and effects.

## Online Multiplayer

Load MQTT.js and PeerJS first, or pass them as `mqtt` and `Peer`.

```js
import { NetMultiplayer } from "s-squared-engine";

const net = new NetMultiplayer({
  onStatus: (text) => showStatus(text),
  onStateChange: (state) => drawLobby(state.slots, state.started),
  // Guest only
  onRemoteStream: (stream) => { video.srcObject = stream; video.play(); },
  onFallbackFrame: (jpg) => { image.src = jpg; },
  onVideoActive: (live) => { video.hidden = !live; image.hidden = live; },
  onDisconnect: (reason) => showMenu(reason), // "timeout", "full", "kicked", "closed" or "lost"
});

// Host
const code = net.hostRoom(engine.displayCanvas, audio.streamDest);
net.startSession();
for (let i = 1; i < 4; i++) input.setRemote(i); // ignore local keys and pads for guests
// Host, every tick, before input.poll()
net.pumpInputs();
for (let i = 1; i < 4; i++) input.setExternalMask(i, net.remoteMasks[i]);

// Guest
net.joinRoom(code);
// Guest, every tick, after input.poll()
net.sendInput(input.curr[0]);
```

- The host must call `pumpInputs()` every tick, or guest buttons never reach `remoteMasks`.
- `setRemote(i, false)` gives a slot back to local players after the session.
- `kick(slot)` removes a guest. `returnToLobby()` ends the session and keeps the room open.
- A guest whose connection drops gets the same seat back on return.

## Tests

Run `npm test` with Node 20 or newer. There is nothing to install.

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 JKHZ.
