/**
 * S-Squared Online 4-Player Multiplayer Transport Layer
 * Host-authoritative architecture:
 * - Guests send 16-bit input bitmasks over MQTT signaling.
 * - Host streams canvas video + Web Audio stream over WebRTC (PeerJS),
 *   with an automatic JPEG-over-MQTT fallback when NAT blocks WebRTC.
 *
 * Requires optional global/injected `mqtt` (MQTT.js) and `Peer` (PeerJS) libraries
 * if using online multiplayer.
 */

const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

export class NetMultiplayer {
  constructor(options = {}) {
    this.mqttUrl = options.mqttUrl || "wss://broker.emqx.io:8084/mqtt";
    this.topicBase = options.topicBase || "ssquared/v1/";
    this.maxPlayers = options.maxPlayers || 4;
    this.codeLength = options.codeLength || 6;
    this.iceServers = options.iceServers || DEFAULT_ICE_SERVERS;
    this.mqttLib = options.mqtt || (typeof mqtt !== "undefined" ? mqtt : null);
    this.PeerLib = options.Peer || (typeof Peer !== "undefined" ? Peer : null);

    this.role = null; // null | "host" | "guest"
    this.code = "";
    this.slotIndex = 0;
    this.remoteMasks = new Uint16Array(this.maxPlayers);
    this.slots = [];
    this.connected = false;
    this.started = false;

    this._mq = null;
    this._peer = null;
    this._cid = "";
    this._peerId = "";
    this._guests = [];
    this._stream = null;
    this._frameTimer = null;
    this._frameCanvas = null;
    this._frameCtx = null;
    this._lastSentMask = -1;

    // Event callbacks
    this.onStateChange = options.onStateChange || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.onRemoteStream = options.onRemoteStream || (() => {});
    this.onFallbackFrame = options.onFallbackFrame || (() => {});
  }

  _rand(max) {
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] % max;
    }
    return Math.floor(Math.random() * max);
  }

  _genId(len = 10, chars = "abcdefghijklmnopqrstuvwxyz0123456789") {
    let out = "";
    for (let i = 0; i < len; i++) out += chars[this._rand(chars.length)];
    return out;
  }

  _genCode() {
    return this._genId(this.codeLength, "0123456789");
  }

  _pub(subtopic, payload) {
    if (!this._mq || !this._mq.connected || !this.code) return;
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    try {
      this._mq.publish(`${this.topicBase}${this.code}/${subtopic}`, body, { qos: 0 });
    } catch (_) {}
  }

  /** Start hosting a room and wait for up to maxPlayers-1 remote guests. */
  hostRoom(canvas, audioStreamDest = null) {
    if (!this.mqttLib) {
      this.onStatus("MQTT library not loaded");
      return null;
    }
    this.leave();

    this.role = "host";
    this.slotIndex = 0;
    this.code = this._genCode();
    this._cid = this._genId(10);
    this._canvas = canvas;
    this._audioStreamDest = audioStreamDest;
    this.slots = Array.from({ length: this.maxPlayers }, (_, i) => ({
      slot: i,
      occupied: i === 0,
      ready: false,
      label: i === 0 ? "P1 HOST" : `P${i + 1} OPEN`,
    }));

    if (this.PeerLib) {
      try {
        this._peer = new this.PeerLib(undefined, {
          debug: 0,
          config: { iceServers: this.iceServers },
        });
        this._peer.on("open", (id) => { this._peerId = id; });
        this._peer.on("error", () => {});
      } catch (_) {}
    }

    this._mq = this.mqttLib.connect(this.mqttUrl, {
      clientId: `ssq_h_${this._cid}`,
      connectTimeout: 8000,
      keepalive: 30,
      clean: true,
    });

    this._mq.on("connect", () => {
      this._mq.subscribe(`${this.topicBase}${this.code}/c2h`, () => {
        this.connected = true;
        this.onStatus(`ROOM LIVE: ${this.code}`);
        this._broadcastState();
      });
    });

    this._mq.on("message", (_topic, payload) => {
      let msg;
      try { msg = JSON.parse(payload.toString()); } catch (_) { return; }
      if (!msg || !msg.cid) return;

      if (msg.t === "hello") {
        let g = this._guests.find((x) => x.cid === msg.cid);
        if (!g) {
          const free = this.slots.find((s) => !s.occupied);
          if (!free) {
            this._pub(`g/${msg.cid}`, { t: "full" });
            return;
          }
          free.occupied = true;
          free.ready = false;
          free.label = `P${free.slot + 1} GUEST`;
          g = { slot: free.slot, cid: msg.cid, peerId: msg.peerId || "", call: null, rtcOk: false };
          this._guests.push(g);
        } else if (msg.peerId) {
          g.peerId = msg.peerId;
        }
        this._pub(`g/${msg.cid}`, { t: "welcome", slot: g.slot });
        if (this.started) this._streamToGuest(g);
        this._broadcastState();
      } else if (msg.t === "in") {
        const g = this._guests.find((x) => x.cid === msg.cid);
        if (g) this.remoteMasks[g.slot] = msg.m & 0xffff;
      } else if (msg.t === "rtc_ok") {
        const g = this._guests.find((x) => x.cid === msg.cid);
        if (g) g.rtcOk = true;
      } else if (msg.t === "bye") {
        this._removeGuest(msg.cid);
      }
    });

    return this.code;
  }

  /** Join an existing room by its numeric code. */
  joinRoom(code) {
    if (!this.mqttLib) {
      this.onStatus("MQTT library not loaded");
      return;
    }
    this.leave();

    this.role = "guest";
    this.code = String(code).replace(/[^0-9]/g, "").slice(0, this.codeLength);
    this._cid = this._genId(10);

    if (this.PeerLib) {
      try {
        this._peer = new this.PeerLib(undefined, {
          debug: 0,
          config: { iceServers: this.iceServers },
        });
        this._peer.on("open", (id) => {
          this._peerId = id;
          this._pub("c2h", { t: "hello", cid: this._cid, peerId: id });
        });
        this._peer.on("call", (call) => {
          call.answer();
          call.on("stream", (remoteStream) => {
            this._pub("c2h", { t: "rtc_ok", cid: this._cid });
            this.onRemoteStream(remoteStream);
          });
        });
      } catch (_) {}
    }

    this._mq = this.mqttLib.connect(this.mqttUrl, {
      clientId: `ssq_g_${this._cid}`,
      connectTimeout: 8000,
      keepalive: 30,
      clean: true,
    });

    this._mq.on("connect", () => {
      this._mq.subscribe([
        `${this.topicBase}${this.code}/state`,
        `${this.topicBase}${this.code}/frame`,
        `${this.topicBase}${this.code}/g/${this._cid}`,
      ], () => {
        this._pub("c2h", { t: "hello", cid: this._cid, peerId: this._peerId });
        this.onStatus(`JOINING ${this.code}...`);
      });
    });

    this._mq.on("message", (topic, payload) => {
      if (topic.endsWith("/frame")) {
        this.onFallbackFrame(payload.toString());
        return;
      }
      let msg;
      try { msg = JSON.parse(payload.toString()); } catch (_) { return; }
      if (msg.t === "welcome") {
        this.slotIndex = msg.slot;
        this.connected = true;
        this.onStatus(`JOINED AS P${msg.slot + 1}`);
      } else if (msg.t === "state") {
        this.slots = msg.slots || [];
        this.started = !!msg.started;
        this.onStateChange(msg);
      } else if (msg.t === "full") {
        this.onStatus("ROOM FULL");
        this.leave();
      }
    });
  }

  /** Host: begin streaming video/audio + fallback frames to all guests. */
  startSession() {
    if (this.role !== "host") return;
    this.started = true;
    for (const g of this._guests) this._streamToGuest(g);
    this._startFrameRelay();
    this._broadcastState();
  }

  /** Guest: send current 16-bit input bitmask to the host whenever it changes. */
  sendInput(mask) {
    if (this.role !== "guest" || !this.connected) return;
    const m = mask & 0xffff;
    if (m === this._lastSentMask) return;
    this._lastSentMask = m;
    this._pub("c2h", { t: "in", cid: this._cid, m });
  }

  _buildMediaStream() {
    if (this._stream) return this._stream;
    if (!this._canvas || !this._canvas.captureStream) return null;
    const vs = this._canvas.captureStream(30);
    this._stream = new MediaStream();
    vs.getVideoTracks().forEach((tr) => this._stream.addTrack(tr));
    if (this._audioStreamDest && this._audioStreamDest.stream) {
      this._audioStreamDest.stream.getAudioTracks().forEach((tr) => this._stream.addTrack(tr));
    }
    return this._stream;
  }

  _streamToGuest(g) {
    if (!g.peerId || !this._peer || this._peer.destroyed || !this._peer.open) return;
    const ms = this._buildMediaStream();
    if (!ms) return;
    try {
      if (g.call) g.call.close();
      g.call = this._peer.call(g.peerId, ms);
    } catch (_) {}
  }

  _startFrameRelay(width = 256, height = 224) {
    if (this._frameTimer || !this._canvas) return;
    if (!this._frameCanvas) {
      this._frameCanvas = document.createElement("canvas");
      this._frameCanvas.width = width;
      this._frameCanvas.height = height;
      this._frameCtx = this._frameCanvas.getContext("2d");
    }
    this._frameTimer = setInterval(() => {
      if (!this.started || this.role !== "host" || !this._mq || !this._mq.connected) return;
      if (!this._guests.some((g) => !g.rtcOk)) return;
      try {
        this._frameCtx.drawImage(this._canvas, 0, 0, width, height);
        const jpg = this._frameCanvas.toDataURL("image/jpeg", 0.55);
        this._pub("frame", jpg);
      } catch (_) {}
    }, 85);
  }

  _removeGuest(cid) {
    const idx = this._guests.findIndex((g) => g.cid === cid);
    if (idx < 0) return;
    const g = this._guests[idx];
    try { if (g.call) g.call.close(); } catch (_) {}
    this.remoteMasks[g.slot] = 0;
    if (this.slots[g.slot]) {
      this.slots[g.slot].occupied = false;
      this.slots[g.slot].ready = false;
      this.slots[g.slot].label = `P${g.slot + 1} OPEN`;
    }
    this._guests.splice(idx, 1);
    this._broadcastState();
  }

  _broadcastState() {
    const state = { t: "state", code: this.code, slots: this.slots, started: this.started };
    this._pub("state", state);
    this.onStateChange(state);
  }

  leave() {
    if (this.role === "guest" && this.connected) {
      this._pub("c2h", { t: "bye", cid: this._cid });
    }
    if (this._frameTimer) {
      clearInterval(this._frameTimer);
      this._frameTimer = null;
    }
    if (this._stream) {
      this._stream.getTracks().forEach((tr) => tr.stop());
      this._stream = null;
    }
    for (const g of this._guests) {
      try { if (g.call) g.call.close(); } catch (_) {}
    }
    this._guests = [];
    if (this._peer) {
      try { this._peer.destroy(); } catch (_) {}
      this._peer = null;
    }
    if (this._mq) {
      try { this._mq.end(true); } catch (_) {}
      this._mq = null;
    }
    this.remoteMasks.fill(0);
    this.role = null;
    this.code = "";
    this.connected = false;
    this.started = false;
    this._lastSentMask = -1;
  }
}
