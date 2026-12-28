/**
 * S-Squared Online 4-Player Multiplayer Transport Layer
 * Host-authoritative architecture:
 * - Guests send 16-bit input bitmasks over MQTT signaling.
 * - Host streams canvas video + Web Audio stream over WebRTC (PeerJS),
 *   with an automatic JPEG-over-MQTT fallback until video frames arrive, and again if they stop.
 *
 * Host: call pumpInputs() once per tick, then read remoteMasks.
 * Guest: call sendInput(mask) once per tick.
 *
 * Requires optional global/injected `mqtt` (MQTT.js) and `Peer` (PeerJS) libraries
 * if using online multiplayer.
 */

const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

const INPUT_QUEUE_MAX = 8;
const INPUT_SILENT_MS = 1500;    // host: let go of a guest's buttons after this long without news
const INPUT_REPEAT_MS = 250;     // guest: repeat an unchanged mask this often
const HELLO_MS = 1000;
const VIDEO_CHECK_MS = 400;
const VIDEO_STALL_MS = 2500;

export class NetMultiplayer {
  constructor(options = {}) {
    this.mqttUrl = options.mqttUrl || "wss://broker.emqx.io:8084/mqtt";
    this.topicBase = options.topicBase || "ssquared/v1/";
    this.maxPlayers = options.maxPlayers || 4;
    this.codeLength = options.codeLength || 6;
    this.iceServers = options.iceServers || DEFAULT_ICE_SERVERS;
    this.mqttLib = options.mqtt || (typeof mqtt !== "undefined" ? mqtt : null);
    this.joinTimeoutMs = options.joinTimeoutMs ?? 12000;
    this.hostLostMs = options.hostLostMs ?? 20000;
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
    this._lastSentAt = 0;
    this._inputQueues = Array.from({ length: this.maxPlayers }, () => []);
    this._lastInputAt = new Array(this.maxPlayers).fill(0);
    this._seatCids = [];       // who last sat in each slot, so a dropped guest gets that seat back
    this._helloTimer = null;
    this._joinTimer = null;
    this._lostTimer = null;
    this._videoTimer = null;
    this._videoActive = false;
    this._releaseInput = () => this.sendInput(0);
    this._onVisibility = () => { if (document.hidden) this.sendInput(0); };

    // Event callbacks
    this.onStateChange = options.onStateChange || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.onRemoteStream = options.onRemoteStream || (() => {});
    this.onFallbackFrame = options.onFallbackFrame || (() => {});
    /** Guest: true once live video frames arrive, false when they stop and fallback frames resume. */
    this.onVideoActive = options.onVideoActive || (() => {});
    /** Guest: the room is gone. reason is "timeout", "full", "kicked", "closed", or "lost". */
    this.onDisconnect = options.onDisconnect || (() => {});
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
        this._peer.on("open", (id) => {
          this._peerId = id;
          if (this.started) for (const g of this._guests) if (!g.call) this._streamToGuest(g);
        });
        this._peer.on("error", () => {});
      } catch (_) {}
    }

    const mq = this._mq = this.mqttLib.connect(this.mqttUrl, {
      clientId: `ssq_h_${this._cid}`,
      connectTimeout: 8000,
      keepalive: 30,
      clean: true,
      // The broker sends this if the host drops off without leaving.
      will: { topic: `${this.topicBase}${this.code}/state`, payload: JSON.stringify({ t: "lost" }), qos: 0, retain: false },
    });

    mq.on("connect", () => {
      if (this._mq !== mq) return;
      mq.subscribe(`${this.topicBase}${this.code}/c2h`, () => {
        if (this._mq !== mq) return;
        this.connected = true;
        this.onStatus(`ROOM LIVE: ${this.code}`);
        this._broadcastState();
      });
    });

    mq.on("message", (_topic, payload) => {
      if (this._mq !== mq) return;
      let msg;
      try { msg = JSON.parse(payload.toString()); } catch (_) { return; }
      if (!msg || !msg.cid) return;

      if (msg.t === "hello") {
        let g = this._guests.find((x) => x.cid === msg.cid);
        if (!g) {
          const open = this.slots.filter((s) => !s.occupied);
          const free = open.find((s) => this._seatCids[s.slot] === msg.cid)
            || open.find((s) => !this._seatCids[s.slot])
            || open[0];
          if (!free) {
            this._pub(`g/${msg.cid}`, { t: "full" });
            return;
          }
          this._seatCids[free.slot] = msg.cid;
          free.occupied = true;
          free.ready = false;
          free.label = `P${free.slot + 1} GUEST`;
          g = { slot: free.slot, cid: msg.cid, peerId: msg.peerId || "", call: null, rtcOk: false };
          this._guests.push(g);
          if (this.started) this._streamToGuest(g);
        } else if (msg.peerId && msg.peerId !== g.peerId) {
          g.peerId = msg.peerId;
          if (this.started) this._streamToGuest(g);
        }
        this._pub(`g/${msg.cid}`, { t: "welcome", slot: g.slot });
        this._broadcastState();
      } else if (msg.t === "in") {
        const g = this._guests.find((x) => x.cid === msg.cid);
        if (g) this._queueInput(g.slot, msg.m & 0xffff);
      } else if (msg.t === "rtc_ok") {
        const g = this._guests.find((x) => x.cid === msg.cid);
        if (g) g.rtcOk = true;
      } else if (msg.t === "rtc_lost") {
        const g = this._guests.find((x) => x.cid === msg.cid);
        if (g) g.rtcOk = false;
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
        const peer = this._peer = new this.PeerLib(undefined, {
          debug: 0,
          config: { iceServers: this.iceServers },
        });
        peer.on("open", (id) => {
          if (this._peer !== peer) return;
          this._peerId = id;
          this._sendHello();
        });
        peer.on("call", (call) => {
          if (this._peer !== peer) return;
          call.answer();
          call.on("stream", (remoteStream) => {
            if (this._peer !== peer) return;
            this._watchVideo(call);
            this.onRemoteStream(remoteStream);
          });
        });
        peer.on("error", () => {});
      } catch (_) {}
    }

    if (typeof window !== "undefined") {
      window.addEventListener("blur", this._releaseInput);
      document.addEventListener("visibilitychange", this._onVisibility);
    }
    this._joinTimer = setTimeout(() => this._disconnect("timeout", `NO HOST FOUND FOR ${this.code}`), this.joinTimeoutMs);

    const mq = this._mq = this.mqttLib.connect(this.mqttUrl, {
      clientId: `ssq_g_${this._cid}`,
      connectTimeout: 8000,
      keepalive: 30,
      clean: true,
      will: { topic: `${this.topicBase}${this.code}/c2h`, payload: JSON.stringify({ t: "bye", cid: this._cid }), qos: 0, retain: false },
    });

    mq.on("connect", () => {
      if (this._mq !== mq) return;
      mq.subscribe([
        `${this.topicBase}${this.code}/state`,
        `${this.topicBase}${this.code}/frame`,
        `${this.topicBase}${this.code}/g/${this._cid}`,
      ], () => {
        if (this._mq !== mq) return;
        if (this.connected) {
          this._hostLost(); // back after a dropped connection, until the host answers
        } else {
          this.onStatus(`JOINING ${this.code}...`);
          clearInterval(this._helloTimer);
          this._helloTimer = setInterval(() => this._sendHello(), HELLO_MS);
        }
        this._sendHello();
      });
    });

    mq.on("message", (topic, payload) => {
      if (this._mq !== mq) return;
      if (topic.endsWith("/frame")) {
        if (this.started && !this._videoActive) this.onFallbackFrame(payload.toString());
        return;
      }
      let msg;
      try { msg = JSON.parse(payload.toString()); } catch (_) { return; }
      if (!msg) return;
      if (msg.t === "welcome") {
        this._stopJoining();
        this._hostFound();
        this.slotIndex = msg.slot;
        this.connected = true;
        this.onStatus(`JOINED AS P${msg.slot + 1}`);
      } else if (msg.t === "state") {
        if (!this.connected) return;
        this._hostFound();
        this.slots = msg.slots || [];
        this.started = !!msg.started;
        if (!this.started) this._stopVideo();
        this.onStateChange(msg);
      } else if (msg.t === "lost") {
        if (this.connected) this._hostLost();
      } else if (msg.t === "full") {
        this._disconnect("full", "ROOM FULL");
      } else if (msg.t === "kicked") {
        this._disconnect("kicked", "KICKED BY HOST");
      } else if (msg.t === "closed") {
        this._disconnect("closed", "THE HOST CLOSED THE ROOM");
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

  /** Host: end the session but keep the room, so everyone can ready up again. */
  returnToLobby() {
    if (this.role !== "host" || !this.started) return;
    this.started = false;
    clearInterval(this._frameTimer);
    this._frameTimer = null;
    for (const g of this._guests) {
      try { if (g.call) g.call.close(); } catch (_) {}
      g.call = null;
      g.rtcOk = false;
    }
    for (const s of this.slots) {
      s.ready = false;
      this._clearInput(s.slot);
    }
    this._broadcastState();
  }

  /** Host: remove the guest in a slot (1 to maxPlayers-1). */
  kick(slot) {
    if (this.role !== "host") return;
    const g = this._guests.find((x) => x.slot === slot);
    if (!g) return;
    this._pub(`g/${g.cid}`, { t: "kicked" });
    this._seatCids[slot] = "";
    this._removeGuest(g.cid);
  }

  /**
   * Host: call once per tick before reading remoteMasks. Plays back one button change per guest
   * per tick, so a quick tap is never lost, and lets go for a guest who has gone quiet.
   */
  pumpInputs() {
    const now = Date.now();
    for (let i = 1; i < this.maxPlayers; i++) {
      if (this._inputQueues[i].length) this.remoteMasks[i] = this._inputQueues[i].shift();
      else if (this.remoteMasks[i] && now - this._lastInputAt[i] > INPUT_SILENT_MS) this.remoteMasks[i] = 0;
    }
  }

  _queueInput(slot, mask) {
    const q = this._inputQueues[slot];
    this._lastInputAt[slot] = Date.now();
    if (mask !== (q.length ? q[q.length - 1] : this.remoteMasks[slot])) q.push(mask);
    if (q.length > INPUT_QUEUE_MAX) q.shift();
  }

  _clearInput(slot) {
    this._inputQueues[slot] = [];
    this.remoteMasks[slot] = 0;
  }

  _sendHello() {
    this._pub("c2h", { t: "hello", cid: this._cid, peerId: this._peerId });
  }

  _stopJoining() {
    clearInterval(this._helloTimer);
    clearTimeout(this._joinTimer);
    this._helloTimer = this._joinTimer = null;
  }

  /** Guest: the host or this guest dropped off. Give the room time to come back. */
  _hostLost() {
    if (this._lostTimer) return;
    this.onStatus("LOST THE HOST, WAITING...");
    this._lostTimer = setTimeout(() => this._disconnect("lost", "LOST CONNECTION TO THE HOST"), this.hostLostMs);
  }

  _hostFound() {
    if (!this._lostTimer) return;
    clearTimeout(this._lostTimer);
    this._lostTimer = null;
    this.onStatus("CONNECTED");
  }

  _disconnect(reason, status) {
    this.leave();
    this.onStatus(status);
    this.onDisconnect(reason);
  }

  /**
   * Guest: a stream is announced before any picture comes through, and some networks never let one
   * through. The host keeps sending fallback frames until decoded frames are counted here.
   */
  _watchVideo(call) {
    this._stopVideo();
    let seen = 0;
    let at = 0;
    const timer = this._videoTimer = setInterval(async () => {
      let frames = 0;
      try {
        const stats = await call.peerConnection.getStats();
        stats.forEach((s) => {
          if (s.type === "inbound-rtp" && s.kind === "video") frames += s.framesDecoded || 0;
        });
      } catch (_) {}
      if (this._videoTimer !== timer) return;
      if (frames > seen) {
        seen = frames;
        at = Date.now();
        if (!this._videoActive) this._setVideoActive(true);
      } else if (this._videoActive && Date.now() - at > VIDEO_STALL_MS) {
        this._setVideoActive(false);
      }
    }, VIDEO_CHECK_MS);
  }

  _setVideoActive(on) {
    this._videoActive = on;
    this._pub("c2h", { t: on ? "rtc_ok" : "rtc_lost", cid: this._cid });
    this.onVideoActive(on);
  }

  _stopVideo() {
    clearInterval(this._videoTimer);
    this._videoTimer = null;
    if (!this._videoActive) return;
    this._videoActive = false;
    this.onVideoActive(false);
  }

  /**
   * Guest: send the current 16-bit input bitmask to the host. Call once per tick. Changes go out
   * at once, and an unchanged mask is repeated a few times a second so the host knows it is held.
   */
  sendInput(mask) {
    if (this.role !== "guest" || !this.connected) return;
    const m = mask & 0xffff;
    const now = Date.now();
    if (m === this._lastSentMask && now - this._lastSentAt < INPUT_REPEAT_MS) return;
    this._lastSentMask = m;
    this._lastSentAt = now;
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
      g.rtcOk = false;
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
    this._clearInput(g.slot);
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
    if (this.role === "host") this._pub("state", { t: "closed" });
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", this._releaseInput);
      document.removeEventListener("visibilitychange", this._onVisibility);
    }
    this._stopJoining();
    clearTimeout(this._lostTimer);
    this._lostTimer = null;
    this._stopVideo();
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
      try { this._mq.end(false); } catch (_) {}
      this._mq = null;
    }
    for (let i = 0; i < this.maxPlayers; i++) this._clearInput(i);
    this._seatCids = [];
    this._peerId = "";
    this.role = null;
    this.code = "";
    this.connected = false;
    this.started = false;
    this._lastSentMask = -1;
  }
}
