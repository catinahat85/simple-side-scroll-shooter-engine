/**
 * S-Squared Web Audio API 16-Bit Retro Synth & SFX Engine
 * Supports standard oscillators (square/triangle/sawtooth/sine), 2-operator FM synthesis
 * (Genesis YM2612 style), sample-and-hold gritty noise drums, iOS silent-switch unlock,
 * and a lookahead 16th-note step sequencer.
 */

// 0.25 seconds of 8-bit silence. iOS needs actual samples to keep the media channel open.
export const SILENT_WAV =
  "data:audio/wav;base64,UklGRvQHAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YdAHAACA" +
  "gICA".repeat(666) + "gA==";

export function mtof(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class AudioEngine {
  constructor(options = {}) {
    this.masterVolume = options.masterVolume ?? 0.28;
    this.musicVolume = options.musicVolume ?? 0.37;
    this.ac = null;
    this.master = null;
    this.streamDest = null;
    this.muted = false;

    this._schedOff = 0;
    this._musicMix = 1;
    this._bgmTimer = null;
    this._bgmStep = 0;
    this._bgmNext = 0;
    this._currentSong = null;
    this._silentEl = null;

    this._isIOS =
      typeof navigator !== "undefined" &&
      (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

    this.play = this._createDefaultSfx();
  }

  init() {
    if (this.ac) {
      if (this.ac.state !== "running" && this.ac.state !== "closed") {
        this.ac.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ac = new AudioCtx();
      this.master = this.ac.createGain();
      this.master.gain.value = this.muted ? 0 : this.masterVolume;

      // Dynamics compressor / limiter so stacked voices never clip
      const lim = this.ac.createDynamicsCompressor();
      lim.threshold.value = -12;
      lim.knee.value = 8;
      lim.ratio.value = 12;
      lim.attack.value = 0.003;
      lim.release.value = 0.15;

      this.master.connect(lim);
      lim.connect(this.ac.destination);

      if (this.ac.createMediaStreamDestination) {
        this.streamDest = this.ac.createMediaStreamDestination();
        lim.connect(this.streamDest);
      }
    } catch (_) {}
  }

  /** Call inside any user pointer/key event to unlock audio on Safari/iOS. */
  unlock() {
    try {
      if (navigator.audioSession) navigator.audioSession.type = "playback";
    } catch (_) {}

    if (this._isIOS) {
      try {
        if (!this._silentEl) {
          this._silentEl = document.createElement("audio");
          this._silentEl.src = SILENT_WAV;
          this._silentEl.loop = true;
          this._silentEl.preload = "auto";
          this._silentEl.setAttribute("playsinline", "");
        }
        if (this._silentEl.paused) {
          this._silentEl.play().catch(() => {});
        }
      } catch (_) {}
    }

    this.init();
    if (this.ac) {
      try {
        if (this.ac.state !== "running") this.ac.resume().catch(() => {});
        const src = this.ac.createBufferSource();
        src.buffer = this.ac.createBuffer(1, 1, 22050);
        src.connect(this.ac.destination);
        src.start(0);
      } catch (_) {}
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master && this.ac) {
      this.master.gain.setValueAtTime(
        this.muted ? 0 : this.masterVolume,
        this.ac.currentTime
      );
    }
    return this.muted;
  }

  isRunning() {
    return !!(this.ac && this.ac.state === "running");
  }

  /** Basic oscillator tone with optional pitch slide. */
  tone(freq, dur, type = "square", vol = 0.2, delay = 0, slideTo = null) {
    if (!this.ac || this.muted) return;
    const v = vol * this._musicMix;
    try {
      const t = this.ac.currentTime + delay + this._schedOff;
      const osc = this.ac.createOscillator();
      const g = this.ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      }
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(v, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    } catch (_) {}
  }

  /** 2-operator FM voice (Genesis YM2612 flavor). */
  fm(freq, hold, vol, ratio = 2, idx = 5, idxSus = 0.5, opts = {}) {
    if (!this.ac || this.muted) return;
    const v = vol * this._musicMix;
    try {
      const t = this.ac.currentTime + this._schedOff + (opts.delay || 0);
      const h = Math.max(0.05, hold * (opts.pluck ? 1 : 0.92));
      const car = this.ac.createOscillator();
      const mod = this.ac.createOscillator();
      const mg = this.ac.createGain();
      const g = this.ac.createGain();

      car.frequency.setValueAtTime(freq, t);
      mod.frequency.setValueAtTime(freq * ratio, t);
      const dev = freq * ratio;

      if (opts.swell) {
        mg.gain.setValueAtTime(dev * idx * 0.25, t);
        mg.gain.linearRampToValueAtTime(dev * idx, t + opts.swell);
      } else {
        mg.gain.setValueAtTime(dev * idx, t);
      }
      mg.gain.exponentialRampToValueAtTime(
        Math.max(0.5, dev * idxSus),
        t + (opts.swell || 0) + (opts.dec || 0.15)
      );

      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(v, t + 0.006);

      let end;
      if (opts.pluck) {
        g.gain.exponentialRampToValueAtTime(0.0001, t + h);
        end = t + h;
      } else {
        g.gain.linearRampToValueAtTime(v * 0.75, t + h);
        g.gain.exponentialRampToValueAtTime(0.0001, t + h + 0.07);
        end = t + h + 0.07;
      }

      if (!opts.pluck && h > 0.4) {
        const lfo = this.ac.createOscillator();
        const lg = this.ac.createGain();
        lfo.frequency.value = 5.5;
        lg.gain.setValueAtTime(0, t);
        lg.gain.linearRampToValueAtTime(freq * 0.006, t + 0.35);
        lfo.connect(lg);
        lg.connect(car.frequency);
        lfo.start(t);
        lfo.stop(end + 0.03);
      }

      mod.connect(mg);
      mg.connect(car.frequency);
      car.connect(g);
      g.connect(this.master);
      mod.start(t);
      car.start(t);
      mod.stop(end + 0.03);
      car.stop(end + 0.03);
    } catch (_) {}
  }

  /** Sample-and-hold quantized noise burst for gritty retro PCM-style drums. */
  crunch(dur, vol = 0.25, holdN = 4, hp = 800, delay = 0) {
    if (!this.ac || this.muted) return;
    const v = vol * this._musicMix;
    try {
      const t = this.ac.currentTime + this._schedOff + delay;
      const len = Math.max(1, Math.floor(this.ac.sampleRate * dur));
      const buf = this.ac.createBuffer(1, len, this.ac.sampleRate);
      const data = buf.getChannelData(0);
      let cur = 0;
      for (let i = 0; i < len; i++) {
        if (i % holdN === 0) cur = Math.round((Math.random() * 2 - 1) * 8) / 8;
        data[i] = cur;
      }
      const src = this.ac.createBufferSource();
      const filt = this.ac.createBiquadFilter();
      const g = this.ac.createGain();
      src.buffer = buf;
      filt.type = "highpass";
      filt.frequency.value = hp;
      g.gain.setValueAtTime(v, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(filt);
      filt.connect(g);
      g.connect(this.master);
      src.start(t);
    } catch (_) {}
  }

  /** High-passed white noise burst. */
  noise(dur, vol = 0.2, delay = 0, hpFreq = 900) {
    if (!this.ac || this.muted) return;
    const v = vol * this._musicMix;
    try {
      const t = this.ac.currentTime + delay + this._schedOff;
      const len = Math.max(1, Math.floor(this.ac.sampleRate * dur));
      const buf = this.ac.createBuffer(1, len, this.ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = this.ac.createBufferSource();
      const filt = this.ac.createBiquadFilter();
      const g = this.ac.createGain();
      src.buffer = buf;
      filt.type = "highpass";
      filt.frequency.setValueAtTime(hpFreq, t);
      g.gain.setValueAtTime(v, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(filt);
      filt.connect(g);
      g.connect(this.master);
      src.start(t);
      src.stop(t + dur + 0.01);
    } catch (_) {}
  }

  /**
   * Lookahead 16th-note step sequencer decoupled from the 60Hz render loop.
   * song = { bpm: 128, steps: 32, onStep(step, audio, stepSec) }
   * A step that throws is skipped and the song carries on.
   */
  playSong(song) {
    this.stopSong();
    if (!song) return;
    this.init();
    this._currentSong = song;
    this._bgmStep = 0;
    this._bgmNext = this.ac ? this.ac.currentTime + 0.05 : 0;

    let warned = false;
    const stepSec = 60 / (song.bpm || 120) / 4;
    this._bgmTimer = setInterval(() => {
      if (!this.ac || this.ac.state !== "running" || !this._currentSong) return;
      const now = this.ac.currentTime;
      if (this._bgmNext < now - 0.2) this._bgmNext = now + 0.02;

      while (this._bgmNext < now + 0.12) {
        this._schedOff = Math.max(0, this._bgmNext - now);
        this._musicMix = this.musicVolume;
        try {
          song.onStep(this._bgmStep, this, stepSec);
        } catch (err) {
          if (!warned) console.warn("S-Squared: song step failed", err);
          warned = true;
        } finally {
          this._schedOff = 0;
          this._musicMix = 1;
        }
        if (this._currentSong !== song) return; // the step stopped or changed the song
        this._bgmStep = (this._bgmStep + 1) % (song.steps || 32);
        this._bgmNext += stepSec;
      }
    }, 25);
  }

  stopSong() {
    if (this._bgmTimer !== null) {
      clearInterval(this._bgmTimer);
      this._bgmTimer = null;
    }
    this._currentSong = null;
  }

  _createDefaultSfx() {
    return {
      cursor: () => this.tone(660, 0.05, "square", 0.16),
      confirm: () => {
        this.tone(523, 0.06, "square", 0.2, 0);
        this.tone(784, 0.12, "square", 0.2, 0.06);
      },
      error: () => {
        this.tone(180, 0.12, "sawtooth", 0.2, 0, 120);
        this.tone(140, 0.14, "sawtooth", 0.2, 0.1, 100);
      },
      swing: () => {
        this.crunch(0.06, 0.13, 2, 2200);
        this.tone(560, 0.08, "triangle", 0.11, 0, 150);
      },
      hitLight: () => {
        this.tone(165, 0.11, "sine", 0.5, 0, 44);
        this.fm(120, 0.09, 0.3, 1.41, 6, 0.4, { pluck: true, dec: 0.05 });
        this.crunch(0.07, 0.3, 4, 800);
        this.noise(0.02, 0.2, 0, 3200);
      },
      hitHeavy: () => {
        this.tone(130, 0.26, "sine", 0.62, 0, 30);
        this.fm(72, 0.22, 0.36, 0.5, 10, 0.8, { pluck: true, dec: 0.1 });
        this.crunch(0.16, 0.38, 6, 260);
        this.tone(260, 0.09, "sawtooth", 0.2, 0, 60);
        this.noise(0.03, 0.26, 0, 2600);
      },
      specialGo: () => {
        this.tone(90, 0.3, "sine", 0.55, 0, 30);
        this.crunch(0.12, 0.3, 5, 400);
        this.fm(220, 0.22, 0.26, 2, 5, 0.6, { pluck: true, dec: 0.18 });
        this.fm(440, 0.2, 0.22, 2, 4, 0.5, { pluck: true, dec: 0.16, delay: 0.07 });
        this.fm(660, 0.3, 0.22, 2, 4, 0.5, { pluck: true, dec: 0.2, delay: 0.14 });
      },
      playerHurt: () => {
        this.tone(240, 0.14, "sawtooth", 0.25, 0, 95);
        this.noise(0.09, 0.2, 0, 500);
      },
      shoot: () => {
        this.noise(0.05, 0.07, 0, 2600);
        this.tone(520, 0.05, "sine", 0.07, 0, 240);
      },
      jump: () => this.tone(210, 0.12, "triangle", 0.18, 0, 520),
    };
  }
}
