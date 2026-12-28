/**
 * Simple Side Scroll & Shooter Engine (S-Squared)
 * Core 60Hz fixed-timestep loop, virtual pixel-art canvas pipeline, and screen juice.
 */

export class Engine {
  constructor(options = {}) {
    this.width = options.width || 256;
    this.height = options.height || 224;
    this.fps = options.fps || 60;
    this.step = 1 / this.fps;
    this.scale = options.scale || 2;

    this.displayCanvas = options.canvas || this._createDefaultCanvas();
    this.displayCtx = this.displayCanvas.getContext("2d", { alpha: false });
    this.displayCtx.imageSmoothingEnabled = false;

    this.bufferCanvas = document.createElement("canvas");
    this.bufferCanvas.width = this.width * this.scale;
    this.bufferCanvas.height = this.height * this.scale;
    this.ctx = this.bufferCanvas.getContext("2d", { alpha: false });
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.scale(this.scale, this.scale);

    this.running = false;
    this.lastTime = 0;
    this.accum = 0;
    this.frameCount = 0;

    // Juice & camera feedback
    this.hitstopFrames = 0;
    this.shakeFrames = 0;
    this.shakeMag = 0;
    this.flashFrames = 0;
    this.flashColor = "#ffffff";

    this.scene = null;
    this._rafId = null;
    this._boundLoop = this._loop.bind(this);
  }

  _createDefaultCanvas() {
    const c = document.createElement("canvas");
    c.width = this.width * 4;
    c.height = this.height * 4;
    c.style.imageRendering = "pixelated";
    document.body.appendChild(c);
    return c;
  }

  setScene(scene) {
    if (this.scene && typeof this.scene.onExit === "function") {
      this.scene.onExit(this);
    }
    this.scene = scene;
    if (this.scene && typeof this.scene.onEnter === "function") {
      this.scene.onEnter(this);
    }
  }

  hitstop(frames = 4) {
    this.hitstopFrames = Math.max(this.hitstopFrames, frames);
  }

  shake(frames = 8, magnitude = 2) {
    this.shakeFrames = Math.max(this.shakeFrames, frames);
    this.shakeMag = Math.max(this.shakeMag, magnitude);
  }

  flash(frames = 6, color = "#ffffff") {
    this.flashFrames = Math.max(this.flashFrames, frames);
    this.flashColor = color;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = 0;
    this.accum = 0;
    this._rafId = requestAnimationFrame(this._boundLoop);
  }

  stop() {
    this.running = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _tick() {
    this.frameCount++;

    if (this.shakeFrames > 0) this.shakeFrames--;
    if (this.flashFrames > 0) this.flashFrames--;

    if (this.hitstopFrames > 0) {
      this.hitstopFrames--;
      return;
    }

    if (this.scene && typeof this.scene.update === "function") {
      this.scene.update(this);
    }
  }

  _render() {
    const ctx = this.ctx;
    ctx.save();
    try {
      this._renderScene(ctx);
    } finally {
      ctx.restore(); // a scene that throws must not leave its transform behind
    }
    this._present();
  }

  _renderScene(ctx) {
    ctx.clearRect(0, 0, this.width, this.height);

    if (this.shakeFrames > 0) {
      const ox = Math.round((Math.random() * 2 - 1) * this.shakeMag);
      const oy = Math.round((Math.random() * 2 - 1) * this.shakeMag);
      ctx.translate(ox, oy);
    }

    if (this.scene && typeof this.scene.render === "function") {
      this.scene.render(ctx, this);
    }

    if (this.flashFrames > 0) {
      ctx.fillStyle = this.flashColor;
      ctx.globalAlpha = Math.min(0.85, this.flashFrames * 0.12);
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.globalAlpha = 1;
    }
  }

  _present() {
    // Blit virtual buffer onto display canvas with crisp nearest-neighbor scaling
    const dw = this.displayCanvas.width;
    const dh = this.displayCanvas.height;
    this.displayCtx.imageSmoothingEnabled = false;
    this.displayCtx.fillStyle = "#000000";
    this.displayCtx.fillRect(0, 0, dw, dh);

    const scale = Math.min(dw / this.width, dh / this.height);
    const outW = Math.floor(this.width * scale);
    const outH = Math.floor(this.height * scale);
    const outX = Math.floor((dw - outW) / 2);
    const outY = Math.floor((dh - outH) / 2);

    this.displayCtx.drawImage(
      this.bufferCanvas,
      0, 0, this.bufferCanvas.width, this.bufferCanvas.height,
      outX, outY, outW, outH
    );
  }

  _loop(ts) {
    if (!this.running) return;
    if (!this.lastTime) this.lastTime = ts;
    const dt = Math.min(0.1, (ts - this.lastTime) / 1000);
    this.lastTime = ts;
    // Booked first, so an error in one frame can't end the loop.
    this._rafId = requestAnimationFrame(this._boundLoop);

    this.accum += dt;
    while (this.running && this.accum >= this.step) {
      this.accum -= this.step;
      this._tick();
    }

    this._render();
  }
}
