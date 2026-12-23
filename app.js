(() => {
  'use strict';

  /* =========================================================
     STATE
     ========================================================= */
  const state = {
    muted: false,
    engineOn: false,
    gear: 'P',
    terrain: 'normal',
    acOn: false,
    climatePower: false,
    autoMode: false,
    driverTemp: 23,
    passengerTemp: 23,
    fanLevel: 0,
    recirc: false,
    frontDefrost: false,
    rearDefrost: false,
    seatHeatL: 0,
    seatHeatR: 0,
    hazardOn: false,
    signal: null,
    rainOn: false,
    wiperMode: 0,
    washerActive: false,
    autoWipeCount: 0,
    gloveboxOpen: false,
    sunglassesOn: false,
    flashlightOn: false,
    steerAngle: 0,
    radioPlaying: false,
    radioTrack: 0,
    screenTab: 'home'
  };

  const TRACKS = [
    { name: '陽光海岸公路', sub: 'FM 98.7 · 兜風輕音樂', notes: [261.6, 329.6, 392.0, 523.3, 392.0, 329.6] },
    { name: '小星星冒險號', sub: '兒童電台 · 歡樂旋律', notes: [261.6, 261.6, 392.0, 392.0, 440.0, 440.0, 392.0] },
    { name: '英倫莊園散步', sub: 'FM 102.3 · 優雅鋼琴', notes: [293.7, 349.2, 440.0, 523.3, 440.0, 349.2] }
  ];

  const TERRAIN_INFO = {
    normal: { label: '一般道路', tint: 'transparent', tilt: '0°' },
    grass:  { label: '草地/雪地', tint: 'rgba(180, 225, 255, 0.14)', tilt: '4°' },
    mud:    { label: '泥地車轍', tint: 'rgba(110, 74, 34, 0.2)', tilt: '11°' },
    sand:   { label: '沙地模式', tint: 'rgba(235, 190, 95, 0.18)', tilt: '7°' }
  };

  /* =========================================================
     HIGH-CLARITY WEB AUDIO API ENGINE (Tuned for iPhone speakers)
     - Master Gain + DynamicsCompressor for punchy loudness
     - Synchronous iOS Safari silent-buffer hardware unlock
     ========================================================= */
  let audioCtx = null;
  let masterOut = null;
  let audioUnlocked = false;
  let isPageHidden = false;
  let fanGain = null;
  let fanNode = null;
  let radioTimer = null;
  let blinkerTimer = null;
  let blinkerPhase = false;
  let parkBeepTimer = null;

  function setAudioSessionType(type) {
    try {
      if (navigator.audioSession && 'type' in navigator.audioSession) {
        navigator.audioSession.type = type;
      }
    } catch (_) {}
  }

  function stopFanNodeNow() {
    if (fanGain && audioCtx) {
      try {
        fanGain.gain.cancelScheduledValues(audioCtx.currentTime);
        fanGain.gain.setValueAtTime(0, audioCtx.currentTime);
      } catch (_) {}
    }
    if (fanNode) {
      try { fanNode.stop(); } catch (_) {}
      try { fanNode.disconnect(); } catch (_) {}
      fanNode = null;
    }
    if (fanGain) {
      try { fanGain.disconnect(); } catch (_) {}
      fanGain = null;
    }
  }

  function stopAllBackgroundAudio() {
    isPageHidden = true;
    // 1. Kill looping AC fan node immediately
    stopFanNodeNow();
    // 2. Stop all recurring sound timers
    if (blinkerTimer) { clearInterval(blinkerTimer); blinkerTimer = null; }
    if (radioTimer) { clearInterval(radioTimer); radioTimer = null; }
    if (parkBeepTimer) { clearInterval(parkBeepTimer); parkBeepTimer = null; }
    // 3. Pause & reset HTML5 <audio> element
    try {
      const el = document.getElementById('sfx-player');
      if (el) { el.pause(); el.currentTime = 0; }
    } catch (_) {}
    // 4. Suspend Web AudioContext so nothing plays in background
    if (audioCtx && audioCtx.state === 'running') {
      try { audioCtx.suspend().catch(() => {}); } catch (_) {}
    }
    // 5. Release iOS media playback session so iOS stops keeping audio alive
    setAudioSessionType('auto');
  }

  function resumeForegroundAudio() {
    if (document.hidden) return;
    isPageHidden = false;
    setAudioSessionType('playback');
    if (audioCtx && audioCtx.state === 'suspended') {
      try { audioCtx.resume().catch(() => {}); } catch (_) {}
    }
    updateFanAudio();
    syncBlinkerTimer();
    syncRadioTimer();
    syncReverseBeep();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopAllBackgroundAudio();
    else resumeForegroundAudio();
  });
  window.addEventListener('pagehide', stopAllBackgroundAudio);
  window.addEventListener('freeze', stopAllBackgroundAudio);
  window.addEventListener('blur', stopAllBackgroundAudio);
  window.addEventListener('beforeunload', stopAllBackgroundAudio);
  window.addEventListener('pageshow', resumeForegroundAudio);
  window.addEventListener('focus', resumeForegroundAudio);

  // Use media playback session while active in foreground (ignores iOS Ring/Silent switch)
  setAudioSessionType('playback');

  /* Pure-JS 16-bit PCM WAV generator -> data:audio/wav;base64,...
     Works reliably via HTML5 <audio> even when Web Audio API is muted in some iOS WebViews */
  const wavCache = {};
  function encodeWavDataUri(samples, sampleRate = 22050) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    const bytes = new Uint8Array(buffer);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:audio/wav;base64,' + btoa(bin);
  }

  const wavBlobCache = {};
  function encodeWavBlobUrl(samples, sampleRate = 22050) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    const blob = new Blob([buffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  function buildWavClip(name) {
    if (wavCache[name]) return wavCache[name];
    const sr = 22050;
    let samples;
    if (name === 'chime') {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      samples = new Float32Array(Math.floor(sr * 0.72));
      notes.forEach((f, idx) => {
        const start = Math.floor(idx * 0.09 * sr);
        const len = Math.floor(0.42 * sr);
        for (let i = 0; i < len && start + i < samples.length; i++) {
          const t = i / sr;
          const env = Math.min(1, t * 90) * Math.exp(-t * 7.5);
          samples[start + i] += (Math.sin(2 * Math.PI * f * t) * 0.42 + Math.sin(4 * Math.PI * f * t) * 0.14) * env;
        }
      });
    } else if (name === 'horn') {
      samples = new Float32Array(Math.floor(sr * 0.42));
      for (let i = 0; i < samples.length; i++) {
        const t = i / sr;
        const env = Math.min(1, t * 80) * (t > 0.3 ? Math.max(0, (0.42 - t) / 0.12) : 1);
        const s = Math.sin(2 * Math.PI * 349.23 * t) + 0.6 * Math.sin(2 * Math.PI * 698.46 * t)
                + Math.sin(2 * Math.PI * 440.0 * t) + 0.5 * Math.sin(2 * Math.PI * 880.0 * t);
        samples[i] = Math.tanh(s * 0.55) * 0.75 * env;
      }
    } else if (name === 'spray') {
      samples = new Float32Array(Math.floor(sr * 0.95));
      let lp = 0;
      for (let i = 0; i < samples.length; i++) {
        const t = i / sr;
        const env = Math.min(1, t * 30) * (t > 0.72 ? Math.max(0, (0.95 - t) / 0.23) : 1);
        const w = Math.random() * 2 - 1;
        const hp = w - lp;
        lp = lp * 0.7 + w * 0.3;
        samples[i] = (hp * 0.65 + w * 0.2) * env * 0.55;
      }
    } else if (name === 'engine') {
      samples = new Float32Array(Math.floor(sr * 0.95));
      let phase = 0;
      for (let i = 0; i < samples.length; i++) {
        const t = i / sr;
        const f = t < 0.38 ? 80 + t * 280 : 186 - (t - 0.38) * 140;
        phase += (2 * Math.PI * f) / sr;
        const env = Math.min(1, t * 14) * Math.exp(-Math.max(0, t - 0.35) * 3.0);
        const raw = Math.sin(phase) * 0.5 + Math.sin(phase * 2) * 0.35 + Math.sin(phase * 3) * 0.25;
        samples[i] = Math.tanh(raw * 1.4) * 0.62 * env;
      }
    } else if (name === 'click') {
      samples = new Float32Array(Math.floor(sr * 0.055));
      for (let i = 0; i < samples.length; i++) {
        const t = i / sr;
        samples[i] = Math.sin(2 * Math.PI * (1050 - t * 9000) * t) * Math.exp(-t * 85) * 0.65;
      }
    } else if (name === 'squeak') {
      samples = new Float32Array(Math.floor(sr * 0.22));
      let phase = 0;
      for (let i = 0; i < samples.length; i++) {
        const t = i / sr;
        const f = t < 0.1 ? 760 + t * 6200 : 1380 - (t - 0.1) * 4200;
        phase += (2 * Math.PI * f) / sr;
        samples[i] = Math.sin(phase) * Math.sin(Math.PI * t / 0.22) * 0.55;
      }
    } else {
      return null;
    }
    try { wavBlobCache[name] = encodeWavBlobUrl(samples, sr); } catch (_) {}
    wavCache[name] = encodeWavDataUri(samples, sr);
    return wavBlobCache[name] || wavCache[name];
  }

  function playHtmlWav(name, volume = 1.0) {
    if (state.muted || isPageHidden || document.hidden) return Promise.resolve('muted');
    try {
      setAudioSessionType('playback');
      buildWavClip(name);
      const blobUrl = wavBlobCache[name];
      const dataUrl = wavCache[name];
      const el = document.getElementById('sfx-player') || new Audio();
      const trySrc = (url, label) => {
        if (!url) return Promise.resolve(`ERR:no_${label}`);
        el.src = url;
        el.volume = Math.max(0, Math.min(1, volume));
        el.playsInline = true;
        try { el.load(); } catch (_) {}
        const p = el.play();
        if (p && typeof p.then === 'function') {
          return p.then(() => `OK(${label})`).catch((err) => `ERR:${err?.name || 'play'}`);
        }
        return Promise.resolve(`OK(${label})`);
      };
      return trySrc(blobUrl, 'blob').then((res) => {
        if (res.startsWith('OK')) return res;
        return trySrc(dataUrl, 'data').then((res2) => res2.startsWith('OK') ? res2 : res);
      });
    } catch (err) {
      return Promise.resolve(`ERR:${err?.name || 'throw'}`);
    }
  }

  function ensureAudio() {
    if (isPageHidden || document.hidden) return null;
    setAudioSessionType('playback');
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.12;
      masterOut = audioCtx.createGain();
      masterOut.gain.value = 0.95;
      masterOut.connect(comp);
      comp.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    if (!audioUnlocked && audioCtx) {
      try {
        const silent = audioCtx.createBuffer(1, 1, 22050);
        const s = audioCtx.createBufferSource();
        s.buffer = silent;
        s.connect(audioCtx.destination);
        s.start(0);
        audioUnlocked = true;
      } catch (_) {}
    }
    return audioCtx;
  }

  // Unlock iOS/WebView audio on very first user gesture anywhere
  ['touchstart', 'pointerdown', 'mousedown', 'click', 'keydown'].forEach((ev) => {
    window.addEventListener(ev, () => {
      ensureAudio();
    }, { passive: true });
  });

  function makeNoiseBuffer(ctx, seconds = 1.5, bright = false) {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    if (bright) {
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    } else {
      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        data[i] = (lastOut + 0.08 * white) / 1.08;
        lastOut = data[i];
        data[i] *= 3.2;
      }
    }
    return buffer;
  }

  function playClick(freq = 1040, dur = 0.055, vol = 0.22) {
    if (state.muted) return;
    playHtmlWav('click', 0.65);
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq, now);
    o.frequency.exponentialRampToValueAtTime(freq * 0.42, now + dur);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    o.connect(g); g.connect(masterOut);
    o.start(now); o.stop(now + dur + 0.01);
  }

  function playChime(freqs = [659.25, 880, 1174.66], vol = 0.18) {
    if (state.muted) return;
    playHtmlWav('chime', 0.9);
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    freqs.forEach((f, idx) => {
      const t = ctx.currentTime + idx * 0.085;
      const o = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o2.type = 'triangle';
      o.frequency.setValueAtTime(f, t);
      o2.frequency.setValueAtTime(f * 2, t);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      const subG = ctx.createGain();
      subG.gain.value = 0.22;
      o.connect(g);
      o2.connect(subG); subG.connect(g);
      g.connect(masterOut);
      o.start(t); o2.start(t);
      o.stop(t + 0.36); o2.stop(t + 0.36);
    });
  }

  function playEngineStart() {
    if (state.muted) return;
    playHtmlWav('engine', 0.95);
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    const now = ctx.currentTime;
    // Multi-harmonic engine crank & rev audible on phone speakers
    [95, 190, 285].forEach((base, idx) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const filter = ctx.createBiquadFilter();
      o.type = idx === 0 ? 'sawtooth' : 'triangle';
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, now);
      o.frequency.setValueAtTime(base * 0.65, now);
      o.frequency.linearRampToValueAtTime(base * 1.1, now + 0.14);
      o.frequency.exponentialRampToValueAtTime(base * 1.85, now + 0.42);
      o.frequency.exponentialRampToValueAtTime(base * 0.92, now + 0.98);
      const peak = idx === 0 ? 0.18 : 0.1;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.12);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.05);
      o.connect(filter); filter.connect(g); g.connect(masterOut);
      o.start(now); o.stop(now + 1.1);
    });
    setTimeout(() => playChime([587.3, 880, 1174.66], 0.16), 340);
  }

  function playHorn() {
    if (state.muted) return;
    playHtmlWav('horn', 1.0);
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    const now = ctx.currentTime;
    // Dual-tone luxury SUV horn (F4 + A4 + overtones)
    [349.23, 440.0, 698.46].forEach((f, idx) => {
      const o = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, now);
      filter.type = 'bandpass';
      filter.frequency.value = idx === 2 ? 1200 : 860;
      filter.Q.value = 1.1;
      const peak = idx === 2 ? 0.08 : 0.2;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.02);
      g.gain.setValueAtTime(peak * 0.92, now + 0.28);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      o.connect(filter); filter.connect(g); g.connect(masterOut);
      o.start(now); o.stop(now + 0.44);
    });
  }

  function playSpraySound(duration = 1.1) {
    if (state.muted) return;
    playHtmlWav('spray', 0.95);
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = makeNoiseBuffer(ctx, duration + 0.1, true);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2600, now);
    filter.Q.value = 0.65;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.05);
    g.gain.setValueAtTime(0.24, now + duration - 0.18);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(filter); filter.connect(g); g.connect(masterOut);
    src.start(now); src.stop(now + duration + 0.05);
  }

  function playWiperSwish() {
    if (state.muted) return;
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = makeNoiseBuffer(ctx, 0.34, true);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(680, now);
    filter.frequency.linearRampToValueAtTime(1250, now + 0.16);
    filter.Q.value = 2.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    src.connect(filter); filter.connect(g); g.connect(masterOut);
    src.start(now); src.stop(now + 0.32);
  }

  function playGloveboxSound(open) {
    if (state.muted) return;
    if (open) {
      playClick(780, 0.06, 0.24);
      setTimeout(() => playClick(310, 0.14, 0.22), 110);
    } else {
      playClick(220, 0.12, 0.28);
    }
  }

  function playSqueak() {
    if (state.muted) return;
    playHtmlWav('squeak', 0.9);
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(760, now);
    o.frequency.exponentialRampToValueAtTime(1380, now + 0.09);
    o.frequency.exponentialRampToValueAtTime(920, now + 0.19);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    o.connect(g); g.connect(masterOut);
    o.start(now); o.stop(now + 0.24);
  }

  function updateFanAudio() {
    const active = state.climatePower && state.fanLevel > 0 && !state.muted && !isPageHidden && !document.hidden;
    if (!active) {
      stopFanNodeNow();
      return;
    }
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    if (!fanNode) {
      fanNode = ctx.createBufferSource();
      fanNode.buffer = makeNoiseBuffer(ctx, 2.0, false);
      fanNode.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 620;
      filter.Q.value = 0.7;
      fanGain = ctx.createGain();
      fanGain.gain.value = 0.0001;
      fanNode.connect(filter);
      filter.connect(fanGain);
      fanGain.connect(masterOut);
      fanNode.start();
    }
    const level = 0.04 + state.fanLevel * 0.022;
    fanGain.gain.setTargetAtTime(level, ctx.currentTime, 0.12);
  }

  function syncBlinkerTimer() {
    const needBlink = (state.hazardOn || state.signal !== null) && !isPageHidden && !document.hidden;
    if (needBlink && !blinkerTimer) {
      blinkerPhase = true;
      applyBlinkVisual();
      playClick(1160, 0.035, 0.18);
      blinkerTimer = setInterval(() => {
        if (isPageHidden || document.hidden) return;
        blinkerPhase = !blinkerPhase;
        applyBlinkVisual();
        playClick(blinkerPhase ? 1160 : 840, 0.035, 0.18);
      }, 500);
    } else if (!needBlink && blinkerTimer) {
      clearInterval(blinkerTimer);
      blinkerTimer = null;
      blinkerPhase = false;
      applyBlinkVisual();
    }
  }

  function applyBlinkVisual() {
    const bL = document.getElementById('blink-l');
    const bR = document.getElementById('blink-r');
    bL.classList.toggle('active', blinkerPhase && (state.hazardOn || state.signal === 'L'));
    bR.classList.toggle('active', blinkerPhase && (state.hazardOn || state.signal === 'R'));
  }

  function syncRadioTimer() {
    document.getElementById('eq-bars').classList.toggle('playing', state.radioPlaying && !isPageHidden);
    const shouldPlay = state.radioPlaying && !isPageHidden && !document.hidden;
    if (shouldPlay && !radioTimer) {
      let step = 0;
      const playStep = () => {
        if (!state.radioPlaying || isPageHidden || document.hidden) return;
        const notes = TRACKS[state.radioTrack].notes;
        const freq = notes[step % notes.length];
        step++;
        if (!state.muted) {
          const ctx = ensureAudio();
          if (ctx && masterOut) {
            const now = ctx.currentTime;
            const o = ctx.createOscillator();
            const o2 = ctx.createOscillator();
            const g = ctx.createGain();
            o.type = 'triangle';
            o2.type = 'sine';
            o.frequency.setValueAtTime(freq, now);
            o2.frequency.setValueAtTime(freq * 2, now);
            const g2 = ctx.createGain(); g2.gain.value = 0.25;
            g.gain.setValueAtTime(0.001, now);
            g.gain.linearRampToValueAtTime(0.14, now + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
            o.connect(g); o2.connect(g2); g2.connect(g); g.connect(masterOut);
            o.start(now); o2.start(now);
            o.stop(now + 0.44); o2.stop(now + 0.44);
          }
        }
      };
      playStep();
      radioTimer = setInterval(playStep, 460);
    } else if (!shouldPlay && radioTimer) {
      clearInterval(radioTimer);
      radioTimer = null;
    }
  }

  function syncReverseBeep() {
    const active = state.engineOn && state.gear === 'R' && !state.muted && !isPageHidden && !document.hidden;
    if (active && !parkBeepTimer) {
      parkBeepTimer = setInterval(() => {
        if (state.engineOn && state.gear === 'R' && !isPageHidden && !document.hidden) {
          playClick(1480, 0.09, 0.14);
        }
      }, 950);
    } else if (!active && parkBeepTimer) {
      clearInterval(parkBeepTimer);
      parkBeepTimer = null;
    }
  }

  /* =========================================================
     TOAST FEEDBACK
     ========================================================= */
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('hud-toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  /* =========================================================
     PANORAMIC WINDSHIELD CANVAS: SPRAY JETS, FOAM, RAIN & WIPERS
     ========================================================= */
  const roadCanvas = document.getElementById('road-canvas');
  const rctx = roadCanvas.getContext('2d');
  const canvas = document.getElementById('windshield-canvas');
  const wctx = canvas.getContext('2d');
  let cw = 960, ch = 220;
  let droplets = [];
  let sprayParticles = [];
  let sprayFrames = 0;

  let roadSpeed = 0; // km/h (-14..65)
  let roadOffset = 0; // continuous scrolling phase (0..1)

  let wiperAngle = 0;
  let wiperDir = 1;
  let wiperMoving = false;
  let wiperPauseFrames = 0;
  let lastSwishSide = -1;

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cw = rect.width;
    ch = rect.height;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    roadCanvas.width = Math.round(cw * dpr);
    roadCanvas.height = Math.round(ch * dpr);
    rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resizeCanvas);

  /* Perspective infinite highway overlay strictly clipped above the red Evoque hood */
  function drawInfiniteRoad() {
    const targetSpeed = (state.engineOn && state.gear === 'D')
      ? 65
      : (state.engineOn && state.gear === 'R')
        ? -14
        : 0;

    roadSpeed += (targetSpeed - roadSpeed) * (targetSpeed === 0 ? 0.08 : 0.045);
    if (Math.abs(roadSpeed) < 0.25 && targetSpeed === 0) roadSpeed = 0;

    // Update live speedometer needle & digital readout smoothly
    const spdEl = document.getElementById('needle-spd');
    if (spdEl) {
      const spdFrac = Math.min(1, Math.abs(roadSpeed) / 110);
      const deg = -125 + spdFrac * 210;
      spdEl.style.transform = `rotate(${deg}deg)`;
    }
    const homeGearEl = document.getElementById('home-gear');
    if (homeGearEl) {
      const kmh = Math.round(Math.abs(roadSpeed));
      homeGearEl.textContent = kmh > 0 ? `${state.gear} · ${kmh} km/h` : `${state.gear} 檔`;
    }
    if (!state.washerActive && state.wiperMode === 0) {
      const subEl = document.getElementById('cluster-sub');
      if (subEl) {
        const kmh = Math.round(Math.abs(roadSpeed));
        subEl.textContent = kmh > 0
          ? `${kmh} KM/H`
          : (state.climatePower ? `${state.driverTemp}°C` : 'EVOQUE');
      }
    }

    rctx.clearRect(0, 0, cw, ch);
    if (Math.abs(roadSpeed) < 0.4) return;

    // Advance infinite scrolling offset
    roadOffset = (roadOffset + roadSpeed * 0.00058 + 10) % 1;
    const speedAlpha = Math.min(1, Math.abs(roadSpeed) / 28);
    const curveShift = -state.steerAngle * cw * 0.0028;

    // Road trapezoid geometry matching evoque_windshield_red (center 55%)
    const vpX = cw * 0.515 + curveShift * 0.6;
    const vpY = ch * 0.0;
    const botY = ch * 0.72; // hood top edge starts ~63% middle, dips down at sides

    rctx.save();
    // Clip cleanly to the highway zone ABOVE the red Evoque hood contour
    rctx.beginPath();
    rctx.moveTo(0, ch * 0.02);
    rctx.lineTo(cw, ch * 0.02);
    rctx.lineTo(cw, ch * 0.9);
    // Curve over the sculpted red hood so road never overlaps red paint!
    rctx.quadraticCurveTo(cw * 0.78, ch * 0.67, cw * 0.5, ch * 0.64);
    rctx.quadraticCurveTo(cw * 0.22, ch * 0.67, 0, ch * 0.9);
    rctx.closePath();
    rctx.clip();

    // Subtle scrolling asphalt perspective shimmer bands
    const segCount = 12;
    for (let i = 0; i < segCount; i++) {
      const z0 = ((i + roadOffset) % segCount) / segCount;
      const z1 = Math.min(1, z0 + 1 / segCount);
      const p0 = Math.pow(z0, 2.15);
      const p1 = Math.pow(z1, 2.15);
      const y0 = vpY + (botY - vpY) * p0;
      const y1 = vpY + (botY - vpY) * p1;
      const lw0 = cw * (0.13 + p0 * 0.42);
      const lw1 = cw * (0.13 + p1 * 0.42);
      const rw0 = cw * (0.09 + p0 * 0.36);
      const rw1 = cw * (0.09 + p1 * 0.36);
      const cx0 = vpX - curveShift * (1 - p0) * 0.45;
      const cx1 = vpX - curveShift * (1 - p1) * 0.45;

      // Alternating subtle sunlit/shaded asphalt band for smooth forward motion
      if (i % 2 === 0) {
        rctx.fillStyle = `rgba(38, 44, 52, ${0.22 * speedAlpha * (0.25 + p0 * 0.75)})`;
        rctx.beginPath();
        rctx.moveTo(cx0 - lw0, y0);
        rctx.lineTo(cx0 + rw0, y0);
        rctx.lineTo(cx1 + rw1, y1);
        rctx.lineTo(cx1 - lw1, y1);
        rctx.closePath();
        rctx.fill();
      }
    }

    // Scrolling double-yellow center dashes + white edge dashes + guardrail posts
    const markCount = 14;
    for (let i = 0; i < markCount; i++) {
      const z = ((i + roadOffset) % markCount) / markCount;
      const p = Math.pow(z, 2.25);
      const pNext = Math.pow(Math.min(1, z + 0.036), 2.25);
      if (p < 0.04) continue;

      const y = vpY + (ch * 0.92 - vpY) * p;
      const yN = vpY + (ch * 0.92 - vpY) * pNext;
      const cx = vpX - curveShift * (1 - p) * 0.4;
      const cxN = vpX - curveShift * (1 - pNext) * 0.4;

      // Double yellow center line rushing forward
      const centerX = cx - cw * (0.01 + p * 0.14);
      const centerXN = cxN - cw * (0.01 + pNext * 0.14);
      const sep = 1.5 + p * 4.5;
      rctx.strokeStyle = `rgba(255, 198, 62, ${0.72 * speedAlpha * Math.min(1, p * 2.5)})`;
      rctx.lineWidth = 1.2 + p * 3.8;
      rctx.beginPath();
      rctx.moveTo(centerX - sep, y);
      rctx.lineTo(centerXN - sep, yN);
      rctx.moveTo(centerX + sep, y);
      rctx.lineTo(centerXN + sep, yN);
      rctx.stroke();

      // White left & right lane edge dashes
      const leftX = cx - cw * (0.14 + p * 0.56);
      const leftXN = cxN - cw * (0.14 + pNext * 0.56);
      const rightX = cx + cw * (0.10 + p * 0.46);
      const rightXN = cxN + cw * (0.10 + pNext * 0.46);
      rctx.strokeStyle = `rgba(245, 250, 255, ${0.68 * speedAlpha * Math.min(1, p * 2.5)})`;
      rctx.lineWidth = 1.0 + p * 3.2;
      rctx.beginPath();
      rctx.moveTo(leftX, y);
      rctx.lineTo(leftXN, yN);
      rctx.moveTo(rightX, y);
      rctx.lineTo(rightXN, yN);
      rctx.stroke();

      // Guardrail wooden posts along right & left shoulders rushing by
      const postH = 4 + p * 24;
      const postW = 1.4 + p * 5.2;
      rctx.fillStyle = `rgba(92, 82, 68, ${0.55 * speedAlpha * Math.min(1, p * 2)})`;
      rctx.fillRect(rightX + (4 + p * 20), y - postH, postW, postH);
      rctx.fillRect(leftX - (6 + p * 22), y - postH * 0.85, postW * 0.9, postH * 0.85);
    }

    rctx.restore();
  }

  function addWasherSpray() {
    sprayFrames = 64;
    for (let i = 0; i < 120; i++) {
      const fromLeft = i % 2 === 0;
      const baseX = fromLeft ? cw * 0.34 : cw * 0.66;
      droplets.push({
        x: baseX + (Math.random() - 0.5) * cw * 0.44,
        y: ch * (0.16 + Math.random() * 0.6),
        r: 2.0 + Math.random() * 5.2,
        alpha: 0.6 + Math.random() * 0.38,
        foam: Math.random() < 0.4,
        vy: 0.16 + Math.random() * 0.45
      });
    }
    state.washerActive = true;
    state.autoWipeCount = Math.max(state.autoWipeCount, 3);
    wiperMoving = true;
    playSpraySound(1.1);
  }

  function pointInSweptArc(px, py, cx, cy, R, angleFrac) {
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > R * 1.03 || dist < R * 0.12) return false;
    const ang = Math.atan2(dy, dx);
    const bladeAng = -0.14 - angleFrac * 2.0;
    return Math.abs(ang - bladeAng) < 0.24;
  }

  function drawWiperBlade(pivotX, pivotY, armLen, frac) {
    const ang = -0.14 - frac * 2.0;
    const tipX = pivotX + Math.cos(ang) * armLen;
    const tipY = pivotY + Math.sin(ang) * armLen;

    wctx.save();
    wctx.strokeStyle = 'rgba(18, 22, 28, 0.96)';
    wctx.lineWidth = Math.max(4, ch * 0.024);
    wctx.lineCap = 'round';
    wctx.beginPath();
    wctx.moveTo(pivotX, pivotY);
    wctx.lineTo(tipX, tipY);
    wctx.stroke();

    wctx.strokeStyle = 'rgba(200, 214, 230, 0.36)';
    wctx.lineWidth = 1.4;
    wctx.beginPath();
    wctx.moveTo(pivotX, pivotY);
    wctx.lineTo(tipX, tipY);
    wctx.stroke();

    const bStartX = pivotX + Math.cos(ang) * armLen * 0.34;
    const bStartY = pivotY + Math.sin(ang) * armLen * 0.34;
    wctx.strokeStyle = '#090b0f';
    wctx.lineWidth = Math.max(5, ch * 0.03);
    wctx.beginPath();
    wctx.moveTo(bStartX, bStartY);
    wctx.lineTo(tipX, tipY);
    wctx.stroke();
    wctx.restore();
  }

  function tickWindshield() {
    drawInfiniteRoad();
    wctx.clearRect(0, 0, cw, ch);

    if (state.rainOn && Math.random() < 0.72) {
      droplets.push({
        x: Math.random() * cw,
        y: Math.random() * ch * 0.85,
        r: 1.6 + Math.random() * 2.9,
        alpha: 0.45 + Math.random() * 0.38,
        foam: false,
        vy: 1.15 + Math.random() * 1.45
      });
      if (droplets.length > 300) droplets.splice(0, 25);
    }

    if (sprayFrames > 0) {
      sprayFrames--;
      const nozzles = [cw * 0.36, cw * 0.64];
      nozzles.forEach((nx, idx) => {
        const targetX = idx === 0 ? cw * 0.3 : cw * 0.7;
        const targetY = ch * 0.28;
        const grad = wctx.createLinearGradient(nx, ch * 0.94, targetX, targetY);
        grad.addColorStop(0, 'rgba(205, 244, 255, 0.9)');
        grad.addColorStop(0.45, 'rgba(165, 232, 255, 0.48)');
        grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
        wctx.fillStyle = grad;
        wctx.beginPath();
        wctx.moveTo(nx - 3, ch * 0.94);
        wctx.lineTo(targetX - cw * 0.12, targetY);
        wctx.lineTo(targetX + cw * 0.12, targetY);
        wctx.lineTo(nx + 3, ch * 0.94);
        wctx.closePath();
        wctx.fill();

        for (let k = 0; k < 5; k++) {
          sprayParticles.push({
            x: nx + (Math.random() - 0.5) * 8,
            y: ch * 0.92,
            vx: (targetX - nx) / 14 + (Math.random() - 0.5) * 4.8,
            vy: (targetY - ch * 0.92) / 14 + (Math.random() - 0.5) * 2.6,
            life: 14 + Math.random() * 10
          });
        }
      });
    }

    sprayParticles = sprayParticles.filter((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.25;
      p.life--;
      wctx.fillStyle = `rgba(220, 246, 255, ${Math.max(0, p.life / 24)})`;
      wctx.beginPath();
      wctx.arc(p.x, p.y, 1.9 + Math.random() * 1.5, 0, Math.PI * 2);
      wctx.fill();
      return p.life > 0;
    });

    if (state.rainOn) {
      wctx.strokeStyle = 'rgba(215, 238, 255, 0.44)';
      wctx.lineWidth = 1.3;
      for (let i = 0; i < 20; i++) {
        const rx = Math.random() * cw;
        const ry = Math.random() * ch;
        wctx.beginPath();
        wctx.moveTo(rx, ry);
        wctx.lineTo(rx - 4, ry + 18);
        wctx.stroke();
      }
    }

    const speed = state.wiperMode === 2 ? 0.068 : state.wiperMode === 1 ? 0.025 : 0.048;
    const shouldMove = state.wiperMode > 0 || state.autoWipeCount > 0 || wiperAngle > 0.001;
    if (shouldMove) {
      if (state.wiperMode === 0 && state.autoWipeCount === 0) {
        // Returning directly to parked position and stopping
        wiperPauseFrames = 0;
        wiperDir = -1;
      }
      if (wiperPauseFrames > 0) {
        wiperPauseFrames--;
      } else {
        wiperAngle += wiperDir * speed;
        if (wiperAngle >= 1) {
          wiperAngle = 1;
          wiperDir = -1;
          if (lastSwishSide !== 1) { playWiperSwish(); lastSwishSide = 1; }
        } else if (wiperAngle <= 0) {
          wiperAngle = 0;
          wiperDir = 1;
          lastSwishSide = 0;
          if (state.autoWipeCount > 0) {
            state.autoWipeCount--;
            if (state.autoWipeCount === 0) {
              state.washerActive = false;
            }
          }
          if (state.wiperMode === 0 && state.autoWipeCount === 0) {
            wiperMoving = false;
            wiperPauseFrames = 0;
            state.washerActive = false;
          } else if (state.wiperMode === 1 && state.autoWipeCount === 0) {
            wiperPauseFrames = 30;
          }
        }
      }
    } else {
      wiperAngle = 0;
      wiperDir = 1;
      wiperMoving = false;
      wiperPauseFrames = 0;
      state.washerActive = false;
    }

    const p1x = cw * 0.36, p2x = cw * 0.69, py = ch * 0.99;
    const armLen = Math.min(cw * 0.29, ch * 0.88);
    droplets = droplets.filter((d) => {
      d.y += d.vy;
      if (shouldMove && (pointInSweptArc(d.x, d.y, p1x, py, armLen, wiperAngle) ||
          pointInSweptArc(d.x, d.y, p2x, py, armLen, wiperAngle))) {
        return false;
      }
      wctx.fillStyle = d.foam
        ? `rgba(238, 250, 255, ${d.alpha * 0.82})`
        : `rgba(195, 232, 255, ${d.alpha * 0.72})`;
      wctx.beginPath();
      wctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      wctx.fill();
      wctx.fillStyle = `rgba(255, 255, 255, ${d.alpha * 0.92})`;
      wctx.beginPath();
      wctx.arc(d.x - d.r * 0.3, d.y - d.r * 0.3, d.r * 0.3, 0, Math.PI * 2);
      wctx.fill();
      return d.y < ch + 10;
    });

    drawWiperBlade(p1x, py, armLen, wiperAngle);
    drawWiperBlade(p2x, py, armLen, wiperAngle);
    requestAnimationFrame(tickWindshield);
  }

  /* =========================================================
     UI RENDERING
     ========================================================= */
  function render() {
    document.getElementById('hud-engine-dot').classList.toggle('on', state.engineOn);
    const btnEngine = document.getElementById('btn-engine');
    btnEngine.classList.toggle('running', state.engineOn);
    document.getElementById('engine-label').textContent = state.engineOn ? 'STOP' : 'START';
    document.getElementById('rotary-shifter').classList.toggle('risen', state.engineOn);
    document.getElementById('rotary-shifter').textContent = state.gear;

    document.querySelectorAll('.gear-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gear === state.gear);
    });
    document.getElementById('cluster-gear').textContent = state.gear;

    const rpmDeg = state.engineOn ? (state.gear === 'D' ? -24 : state.gear === 'R' ? -55 : -82) : -125;
    document.getElementById('needle-rpm').style.transform = `rotate(${rpmDeg}deg)`;

    const wsImg = document.getElementById('windshield-img');
    wsImg.classList.toggle('driving', state.engineOn && state.gear === 'D');
    wsImg.style.transform = `scale(${state.engineOn && state.gear === 'D' ? 1.04 : 1}) rotate(${state.steerAngle * 0.035}deg)`;
    document.getElementById('sunglasses-tint').classList.toggle('on', state.sunglassesOn);
    document.getElementById('flashlight-beam').classList.toggle('on', state.flashlightOn);
    document.getElementById('terrain-tint').style.background = TERRAIN_INFO[state.terrain].tint;

    const on = state.climatePower;
    const drvLcd = document.getElementById('lcd-temp-l');
    const pasLcd = document.getElementById('lcd-temp-r');
    drvLcd.textContent = on ? `${state.driverTemp}°C` : '--°';
    pasLcd.textContent = on ? `${state.passengerTemp}°C` : '--°';
    drvLcd.classList.toggle('off', !on);
    pasLcd.classList.toggle('off', !on);
    document.getElementById('dial-val-l').textContent = `${state.driverTemp}°`;
    document.getElementById('dial-val-r').textContent = `${state.passengerTemp}°`;

    document.getElementById('lcd-auto').classList.toggle('auto-on', on && state.autoMode);
    document.getElementById('lcd-ac').classList.toggle('ac-on', on && state.acOn);
    document.getElementById('btn-auto').classList.toggle('active', on && state.autoMode);
    document.getElementById('btn-ac').classList.toggle('on-blue', on && state.acOn);
    document.getElementById('btn-recirc').classList.toggle('on-amber', state.recirc);
    document.getElementById('btn-fdefrost').classList.toggle('on-amber', state.frontDefrost);
    document.getElementById('btn-rdefrost').classList.toggle('on-amber', state.rearDefrost);
    document.getElementById('btn-rain').classList.toggle('on-blue', state.rainOn);
    document.getElementById('btn-hazard').classList.toggle('blinking', state.hazardOn);

    document.querySelectorAll('#fan-bars .fan-bar').forEach((b, idx) => {
      b.classList.toggle('lit', on && idx < state.fanLevel);
    });
    const coolFlow = on && state.fanLevel > 0;
    document.getElementById('ac-breeze-bar').classList.toggle('on', coolFlow);
    document.getElementById('passenger-vent-tag').classList.toggle('on', coolFlow);
    document.getElementById('passenger-vent-tag').textContent = `❄ ${state.passengerTemp}°C · ${state.fanLevel}格`;
    updateFanAudio();

    const sL = document.getElementById('seat-l');
    const sR = document.getElementById('seat-r');
    sL.classList.toggle('hot', state.seatHeatL > 0);
    sR.classList.toggle('hot', state.seatHeatR > 0);
    sL.textContent = `座L ${'🔥'.repeat(state.seatHeatL) || '關'}`;
    sR.textContent = `座R ${'🔥'.repeat(state.seatHeatR) || '關'}`;

    document.querySelectorAll('.terrain-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.terrain === state.terrain);
    });

    document.getElementById('sig-l').classList.toggle('active', state.signal === 'L');
    document.getElementById('sig-r').classList.toggle('active', state.signal === 'R');
    syncBlinkerTimer();
    syncReverseBeep();

    const wiperNames = ['雨刷: 關', '雨刷: 慢', '雨刷: 快'];
    document.getElementById('stalk-status').textContent = state.washerActive ? '噴水清潔中!' : wiperNames[state.wiperMode];
    document.getElementById('stalk-down').classList.toggle('active', state.wiperMode > 0);
    document.getElementById('cluster-sub').textContent =
      state.washerActive ? 'WASH' : state.wiperMode > 0 ? `WIPER ${state.wiperMode}` : (on ? `${state.driverTemp}°C` : 'EVOQUE');

    document.getElementById('steering-wheel').style.transform = `rotate(${state.steerAngle}deg)`;
    document.getElementById('panel-right').classList.toggle('gb-open', state.gloveboxOpen);
    document.getElementById('gb-sun').classList.toggle('active', state.sunglassesOn);
    document.getElementById('gb-flash').classList.toggle('active', state.flashlightOn);

    document.getElementById('home-ac').textContent = on ? `${state.driverTemp}°C · ${state.fanLevel}格` : '已關閉';
    document.getElementById('home-gear').textContent = `${state.gear} 檔`;
    document.getElementById('home-engine').textContent = state.engineOn ? '已啟動' : '待機中';
    document.getElementById('offroad-mode').textContent = TERRAIN_INFO[state.terrain].label;
    document.getElementById('offroad-tilt').textContent = TERRAIN_INFO[state.terrain].tilt;
    document.getElementById('offroad-angle').textContent = `${Math.round(state.steerAngle)}°`;
    document.getElementById('nav-arrow').setAttribute('transform', `translate(150, 56) rotate(${state.steerAngle * 0.7})`);

    document.querySelectorAll('.screen-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === state.screenTab);
    });
    document.querySelectorAll('.screen-pane').forEach((p) => {
      p.classList.toggle('active', p.id === `pane-${state.screenTab}`);
    });

    const tr = TRACKS[state.radioTrack];
    document.getElementById('radio-station').textContent = tr.name;
    document.getElementById('radio-sub').textContent = tr.sub;
    document.getElementById('radio-play').textContent = state.radioPlaying ? '⏸' : '▶';
    document.getElementById('radio-play').classList.toggle('active', state.radioPlaying);
  }

  /* =========================================================
     ACTIONS & EVENTS
     ========================================================= */
  function triggerWasherUp() {
    const arm = document.getElementById('stalk-arm');
    const btnUp = document.getElementById('stalk-up');
    arm.classList.remove('flick-down');
    arm.classList.add('flick-up');
    btnUp.classList.add('flash');
    addWasherSpray();
    render();
    showToast('💦 撥桿往上！前擋風玻璃噴水＋雨刷清潔');
    setTimeout(() => {
      arm.classList.remove('flick-up');
      btnUp.classList.remove('flash');
    }, 360);
  }

  function triggerWiperDown() {
    const arm = document.getElementById('stalk-arm');
    arm.classList.remove('flick-up');
    arm.classList.add('flick-down');
    state.wiperMode = (state.wiperMode + 1) % 3;
    playClick(760 + state.wiperMode * 160, 0.06, 0.2);
    if (state.wiperMode === 1) {
      wiperMoving = true;
      wiperPauseFrames = 0;
      showToast('撥桿往下（第 1 下）：🌧 雨刷慢刷');
    } else if (state.wiperMode === 2) {
      wiperMoving = true;
      wiperPauseFrames = 0;
      showToast('撥桿往下（第 2 下）：🌧 雨刷快刷');
    } else {
      // 3rd press: STOP cleanly and return blades to bottom park
      state.autoWipeCount = 0;
      state.washerActive = false;
      wiperPauseFrames = 0;
      wiperMoving = false;
      if (wiperAngle > 0.001) wiperDir = -1;
      showToast('撥桿往下（第 3 下）：雨刷停止');
    }
    render();
    setTimeout(() => arm.classList.remove('flick-down'), 260);
  }

  function bindEvents() {
    document.getElementById('rotate-dismiss').addEventListener('click', () => {
      document.body.classList.add('ignore-portrait');
      resizeCanvas();
    });

    document.getElementById('btn-engine').addEventListener('click', () => {
      state.engineOn = !state.engineOn;
      if (state.engineOn) {
        playEngineStart();
        showToast('🚗 引擎啟動！排檔旋鈕已升起');
      } else {
        state.gear = 'P';
        playClick(300, 0.16, 0.24);
        showToast('引擎已熄火，自動切回 P 檔');
      }
      render();
    });

    document.getElementById('btn-hazard').addEventListener('click', () => {
      state.hazardOn = !state.hazardOn;
      playClick(760, 0.06, 0.2);
      showToast(state.hazardOn ? '⚠ 雙黃警示燈開啟' : '雙黃警示燈關閉');
      render();
    });

    document.getElementById('btn-auto').addEventListener('click', () => {
      if (state.autoMode && state.climatePower && state.driverTemp === 23 && state.fanLevel === 2) {
        state.climatePower = false;
        state.autoMode = false;
        state.acOn = false;
        state.fanLevel = 0;
        playClick(460, 0.07, 0.18);
        showToast('空調已關閉');
      } else {
        state.climatePower = true;
        state.autoMode = true;
        state.acOn = true;
        state.driverTemp = 23;
        state.passengerTemp = 23;
        state.fanLevel = 2;
        playChime([659.25, 880, 1174.66], 0.18);
        showToast('❄ AUTO 空調開啟：23°C · 風量 2 格');
      }
      render();
    });

    document.getElementById('btn-ac').addEventListener('click', () => {
      playClick(920, 0.055, 0.2);
      if (!state.climatePower) {
        state.climatePower = true;
        state.acOn = true;
        if (state.fanLevel === 0) state.fanLevel = 2;
      } else {
        state.acOn = !state.acOn;
      }
      showToast(state.acOn ? '❄ A/C 冷氣開啟' : 'A/C 冷氣關閉');
      render();
    });

    document.getElementById('btn-recirc').addEventListener('click', () => {
      state.recirc = !state.recirc;
      playClick(820, 0.05, 0.18);
      showToast(state.recirc ? '車內循環開啟' : '車外空氣循環');
      render();
    });
    document.getElementById('btn-fdefrost').addEventListener('click', () => {
      state.frontDefrost = !state.frontDefrost;
      if (state.frontDefrost) { state.climatePower = true; if (state.fanLevel < 4) state.fanLevel = 4; }
      playClick(860, 0.05, 0.18);
      showToast(state.frontDefrost ? '前擋除霧開啟' : '前擋除霧關閉');
      render();
    });
    document.getElementById('btn-rdefrost').addEventListener('click', () => {
      state.rearDefrost = !state.rearDefrost;
      playClick(800, 0.05, 0.18);
      showToast(state.rearDefrost ? '後擋除霧開啟' : '後擋除霧關閉');
      render();
    });
    document.getElementById('btn-rain').addEventListener('click', () => {
      state.rainOn = !state.rainOn;
      playClick(680, 0.06, 0.18);
      showToast(state.rainOn ? '🌧 開始下雨了！試試左邊撥桿' : '☀ 天氣放晴囉');
      render();
    });
    document.getElementById('btn-audio-short').addEventListener('click', () => {
      state.screenTab = 'radio';
      state.radioPlaying = !state.radioPlaying;
      syncRadioTimer();
      playClick(960, 0.05, 0.18);
      render();
    });

    document.getElementById('temp-l-minus').addEventListener('click', () => {
      state.climatePower = true; state.autoMode = false;
      state.driverTemp = Math.max(16, state.driverTemp - 1);
      playClick(700, 0.045, 0.18); render();
    });
    document.getElementById('temp-l-plus').addEventListener('click', () => {
      state.climatePower = true; state.autoMode = false;
      state.driverTemp = Math.min(28, state.driverTemp + 1);
      playClick(940, 0.045, 0.18); render();
    });
    document.getElementById('temp-r-minus').addEventListener('click', () => {
      state.climatePower = true; state.autoMode = false;
      state.passengerTemp = Math.max(16, state.passengerTemp - 1);
      playClick(700, 0.045, 0.18); render();
    });
    document.getElementById('temp-r-plus').addEventListener('click', () => {
      state.climatePower = true; state.autoMode = false;
      state.passengerTemp = Math.min(28, state.passengerTemp + 1);
      playClick(940, 0.045, 0.18); render();
    });

    document.getElementById('fan-minus').addEventListener('click', () => {
      state.autoMode = false;
      state.fanLevel = Math.max(0, state.fanLevel - 1);
      if (state.fanLevel === 0) state.climatePower = false;
      playClick(640, 0.05, 0.18);
      showToast(`風量：${state.fanLevel} 格`);
      render();
    });
    document.getElementById('fan-plus').addEventListener('click', () => {
      state.climatePower = true; state.autoMode = false;
      state.fanLevel = Math.min(7, state.fanLevel + 1);
      playClick(960, 0.05, 0.18);
      showToast(`風量：${state.fanLevel} 格`);
      render();
    });

    document.getElementById('seat-l').addEventListener('click', () => {
      state.seatHeatL = (state.seatHeatL + 1) % 4;
      playClick(780, 0.05, 0.18); render();
    });
    document.getElementById('seat-r').addEventListener('click', () => {
      state.seatHeatR = (state.seatHeatR + 1) % 4;
      playClick(780, 0.05, 0.18); render();
    });

    document.querySelectorAll('.gear-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.engineOn) { state.engineOn = true; playEngineStart(); }
        else playClick(560, 0.07, 0.22);
        state.gear = btn.dataset.gear;
        if (state.gear === 'R') { state.screenTab = 'camera'; showToast('已切換到 R 倒車檔'); }
        else if (state.gear === 'D') showToast('已切換到 D 前進檔，出發囉！');
        render();
      });
    });

    document.querySelectorAll('.terrain-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.terrain = btn.dataset.terrain;
        playChime([523.25, 659.25], 0.15);
        showToast(`地形模式：${TERRAIN_INFO[state.terrain].label}`);
        render();
      });
    });

    document.querySelectorAll('.screen-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.screenTab = tab.dataset.tab;
        playClick(1080, 0.04, 0.18);
        render();
      });
    });

    document.getElementById('radio-play').addEventListener('click', () => {
      state.radioPlaying = !state.radioPlaying;
      syncRadioTimer();
      playClick(880, 0.05, 0.18);
      render();
    });
    document.getElementById('radio-next').addEventListener('click', () => {
      state.radioTrack = (state.radioTrack + 1) % TRACKS.length;
      playClick(1020, 0.05, 0.18);
      render();
    });

    document.getElementById('sig-l').addEventListener('click', () => {
      state.signal = state.signal === 'L' ? null : 'L';
      showToast(state.signal === 'L' ? '◀ 左轉方向燈' : '方向燈關閉');
      render();
    });
    document.getElementById('sig-r').addEventListener('click', () => {
      state.signal = state.signal === 'R' ? null : 'R';
      showToast(state.signal === 'R' ? '▶ 右轉方向燈' : '方向燈關閉');
      render();
    });

    document.getElementById('stalk-up').addEventListener('click', triggerWasherUp);
    document.getElementById('stalk-down').addEventListener('click', triggerWiperDown);

    const stalkBox = document.getElementById('stalk-assembly');
    let stalkStartY = null;
    stalkBox.addEventListener('pointerdown', (e) => { stalkStartY = e.clientY; });
    stalkBox.addEventListener('pointermove', (e) => {
      if (stalkStartY === null) return;
      const dy = e.clientY - stalkStartY;
      if (dy < -24) { stalkStartY = null; triggerWasherUp(); }
      else if (dy > 24) { stalkStartY = null; triggerWiperDown(); }
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      stalkBox.addEventListener(ev, () => { stalkStartY = null; });
    });

    const wheel = document.getElementById('steering-wheel');
    let dragStartX = null;
    let startAngle = 0;
    wheel.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#horn-btn')) return;
      dragStartX = e.clientX;
      startAngle = state.steerAngle;
      wheel.setPointerCapture?.(e.pointerId);
    });
    wheel.addEventListener('pointermove', (e) => {
      if (dragStartX === null) return;
      const dx = e.clientX - dragStartX;
      state.steerAngle = Math.max(-45, Math.min(45, startAngle + dx * 0.65));
      wheel.style.transform = `rotate(${state.steerAngle}deg)`;
      document.getElementById('offroad-angle').textContent = `${Math.round(state.steerAngle)}°`;
      document.getElementById('nav-arrow').setAttribute('transform', `translate(150, 56) rotate(${state.steerAngle * 0.7})`);
      document.getElementById('windshield-img').style.transform =
        `scale(${state.engineOn && state.gear === 'D' ? 1.04 : 1}) rotate(${state.steerAngle * 0.035}deg)`;
    });
    const endWheel = () => {
      if (dragStartX === null) return;
      dragStartX = null;
      state.steerAngle = 0;
      render();
    };
    wheel.addEventListener('pointerup', endWheel);
    wheel.addEventListener('pointercancel', endWheel);

    document.getElementById('horn-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      playHorn();
      showToast('📢 叭叭！（Range Rover 喇叭）');
    });

    document.getElementById('glovebox-open-btn').addEventListener('click', () => {
      state.gloveboxOpen = true;
      playGloveboxSound(true);
      showToast('手套箱已打開！點裡面的寶貝看看');
      render();
    });
    document.getElementById('glovebox-close-btn').addEventListener('click', () => {
      state.gloveboxOpen = false;
      playGloveboxSound(false);
      showToast('手套箱已關上');
      render();
    });

    document.getElementById('gb-sun').addEventListener('click', () => {
      state.sunglassesOn = !state.sunglassesOn;
      playClick(1080, 0.05, 0.2);
      showToast(state.sunglassesOn ? '🕶 戴上太陽眼鏡，陽光變柔和囉' : '收起太陽眼鏡');
      render();
    });
    document.getElementById('gb-flash').addEventListener('click', () => {
      state.flashlightOn = !state.flashlightOn;
      playClick(760, 0.06, 0.22);
      showToast(state.flashlightOn ? '🔦 手電筒打開！照亮前方' : '手電筒關閉');
      render();
    });
    document.getElementById('gb-bear').addEventListener('click', () => {
      playSqueak();
      showToast('🧸 小熊：「哈囉小司機！繫好安全帶喔！」');
    });
    document.getElementById('gb-tissue').addEventListener('click', () => {
      playSpraySound(0.26);
      const t = document.getElementById('floating-tissue');
      t.classList.remove('pop');
      void t.offsetWidth;
      t.classList.add('pop');
      showToast('🧻 抽了一張面紙');
    });
    document.getElementById('gb-map').addEventListener('click', () => {
      state.screenTab = 'nav';
      playChime([523.25, 783.99], 0.16);
      showToast('🗺 中控螢幕已切換到探險地圖');
      render();
    });

    const updateClock = () => {
      const now = new Date();
      document.getElementById('home-clock').textContent =
        `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    };
    updateClock();
    setInterval(updateClock, 15000);

    if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  bindEvents();
  render();
  requestAnimationFrame(() => {
    resizeCanvas();
    tickWindshield();
  });
})();
