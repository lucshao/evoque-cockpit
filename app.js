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
    prevClimateBeforeDefrost: null,
    autoStartedClimateByAC: false,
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
     - Dedicated stoppable buses for fan, radio, spray, and cruise hum
     - Synchronous iOS Safari silent-buffer hardware unlock
     ========================================================= */
  let audioCtx = null;
  let masterOut = null;
  let audioUnlocked = false;
  let isPageHidden = false;
  let fanGain = null;
  let fanNode = null;
  let radioGain = null;
  let radioTimer = null;
  let spraySource = null;
  let sprayGain = null;
  let engineHumNode = null;
  let engineHumGain = null;
  let engineHumFilter = null;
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

  function stopHtmlSfx() {
    try {
      const el = document.getElementById('sfx-player');
      if (el) { el.pause(); el.currentTime = 0; }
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

  function stopRadioNow() {
    if (radioTimer) { clearInterval(radioTimer); radioTimer = null; }
    if (radioGain && audioCtx) {
      try {
        radioGain.gain.cancelScheduledValues(audioCtx.currentTime);
        radioGain.gain.setValueAtTime(0, audioCtx.currentTime);
      } catch (_) {}
    }
    if (radioGain) {
      try { radioGain.disconnect(); } catch (_) {}
      radioGain = null;
    }
  }

  function stopSprayNow() {
    if (sprayGain && audioCtx) {
      try {
        sprayGain.gain.cancelScheduledValues(audioCtx.currentTime);
        sprayGain.gain.setValueAtTime(0, audioCtx.currentTime);
      } catch (_) {}
    }
    if (spraySource) {
      try { spraySource.stop(); } catch (_) {}
      try { spraySource.disconnect(); } catch (_) {}
      spraySource = null;
    }
    if (sprayGain) {
      try { sprayGain.disconnect(); } catch (_) {}
      sprayGain = null;
    }
    stopHtmlSfx();
  }

  function stopEngineHumNow() {
    if (engineHumGain && audioCtx) {
      try {
        engineHumGain.gain.cancelScheduledValues(audioCtx.currentTime);
        engineHumGain.gain.setValueAtTime(0, audioCtx.currentTime);
      } catch (_) {}
    }
    if (engineHumNode) {
      try { engineHumNode.stop(); } catch (_) {}
      try { engineHumNode.disconnect(); } catch (_) {}
      engineHumNode = null;
    }
    if (engineHumFilter) {
      try { engineHumFilter.disconnect(); } catch (_) {}
      engineHumFilter = null;
    }
    if (engineHumGain) {
      try { engineHumGain.disconnect(); } catch (_) {}
      engineHumGain = null;
    }
  }

  function stopAllBackgroundAudio() {
    isPageHidden = true;
    // 1. Kill all continuous/active audio nodes immediately
    stopFanNodeNow();
    stopRadioNow();
    stopSprayNow();
    stopEngineHumNow();
    // 2. Stop all recurring sound timers
    if (blinkerTimer) { clearInterval(blinkerTimer); blinkerTimer = null; }
    if (parkBeepTimer) { clearInterval(parkBeepTimer); parkBeepTimer = null; }
    // 3. Pause & reset HTML5 <audio> element
    stopHtmlSfx();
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
    updateEngineHumAudio();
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
    stopSprayNow();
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
    spraySource = src;
    sprayGain = g;
    src.onended = () => {
      if (spraySource === src) { spraySource = null; sprayGain = null; }
    };
    src.start(now); src.stop(now + duration + 0.05);
  }

  function playLockedChime() {
    if (state.muted) return;
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    [320, 240].forEach((f, idx) => {
      const t = ctx.currentTime + idx * 0.11;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      o.connect(g); g.connect(masterOut);
      o.start(t); o.stop(t + 0.1);
    });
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
    const active = state.engineOn && state.climatePower && state.fanLevel > 0 && !state.muted && !isPageHidden && !document.hidden;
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

  function updateEngineHumAudio() {
    const spd = Math.abs(roadSpeed);
    const active = state.engineOn && (state.gear === 'D' || state.gear === 'R') && spd > 0.6 && !state.muted && !isPageHidden && !document.hidden;
    if (!active) {
      stopEngineHumNow();
      return;
    }
    const ctx = ensureAudio();
    if (!ctx || !masterOut) return;
    if (!engineHumNode) {
      engineHumNode = ctx.createOscillator();
      engineHumNode.type = 'sawtooth';
      engineHumNode.frequency.value = 62;
      engineHumFilter = ctx.createBiquadFilter();
      engineHumFilter.type = 'lowpass';
      engineHumFilter.frequency.value = 180;
      engineHumGain = ctx.createGain();
      engineHumGain.gain.value = 0.0001;
      engineHumNode.connect(engineHumFilter);
      engineHumFilter.connect(engineHumGain);
      engineHumGain.connect(masterOut);
      engineHumNode.start();
    }
    const frac = Math.min(1, spd / 65);
    const freq = state.gear === 'R' ? 54 + frac * 18 : 58 + frac * 52;
    const cutoff = state.gear === 'R' ? 150 + frac * 70 : 165 + frac * 190;
    const gain = state.gear === 'R' ? 0.022 : 0.018 + frac * 0.022;
    engineHumNode.frequency.setTargetAtTime(freq, ctx.currentTime, 0.15);
    engineHumFilter.frequency.setTargetAtTime(cutoff, ctx.currentTime, 0.15);
    engineHumGain.gain.setTargetAtTime(gain, ctx.currentTime, 0.15);
  }

  function syncBlinkerTimer() {
    const needBlink = (state.hazardOn || (state.engineOn && state.signal !== null)) && !isPageHidden && !document.hidden;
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
    } else if (!needBlink) {
      blinkerPhase = false;
      applyBlinkVisual();
    }
  }

  function applyBlinkVisual() {
    const bL = document.getElementById('blink-l');
    const bR = document.getElementById('blink-r');
    bL.classList.toggle('active', blinkerPhase && (state.hazardOn || (state.engineOn && state.signal === 'L')));
    bR.classList.toggle('active', blinkerPhase && (state.hazardOn || (state.engineOn && state.signal === 'R')));
  }

  function syncRadioTimer() {
    const active = state.engineOn && state.radioPlaying && !isPageHidden && !document.hidden;
    document.getElementById('eq-bars').classList.toggle('playing', active);
    if (active && !radioTimer) {
      let step = 0;
      const playStep = () => {
        if (!state.engineOn || !state.radioPlaying || isPageHidden || document.hidden) {
          stopRadioNow();
          return;
        }
        const notes = TRACKS[state.radioTrack].notes;
        const freq = notes[step % notes.length];
        step++;
        if (!state.muted) {
          const ctx = ensureAudio();
          if (ctx && masterOut) {
            if (!radioGain) {
              radioGain = ctx.createGain();
              radioGain.gain.value = 1;
              radioGain.connect(masterOut);
            }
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
            o.connect(g); o2.connect(g2); g2.connect(g); g.connect(radioGain);
            o.start(now); o2.start(now);
            o.stop(now + 0.44); o2.stop(now + 0.44);
          }
        }
      };
      playStep();
      radioTimer = setInterval(playStep, 460);
    } else if (!active) {
      stopRadioNow();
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
  const camCanvas = document.getElementById('camera-canvas');
  const cctx = camCanvas ? camCanvas.getContext('2d') : null;
  let cw = 960, ch = 220;
  let camW = 280, camH = 72;
  let droplets = [];
  let sprayParticles = [];
  let sprayFrames = 0;

  let roadSpeed = 0; // km/h (-14..65)
  let roadDist = 0;  // continuous world distance (meters)
  let zoomPhase = 0; // continuous optical-flow cycle
  let smoothedSteer = 0;

  let wiperAngle = 0;
  let wiperDir = 1;
  let wiperMoving = false;
  let wiperPauseFrames = 0;
  let lastSwishSide = -1;

  function imgToCanvas(u, v) {
    const wsImg = document.getElementById('windshield-img');
    const natW = (wsImg && wsImg.naturalWidth) || 1120;
    const natH = (wsImg && wsImg.naturalHeight) || 630;
    const boxX = -0.02 * cw;
    const boxY = -0.04 * ch;
    const boxW = 1.04 * cw;
    const boxH = 1.08 * ch;
    const imgRatio = natW / natH;
    const boxRatio = boxW / boxH;
    let drawW, drawH, offX, offY;
    if (boxRatio > imgRatio) {
      drawW = boxW;
      drawH = boxW / imgRatio;
      offX = 0;
      offY = (boxH - drawH) * 0.55; // matches CSS object-position: center 55%
    } else {
      drawH = boxH;
      drawW = boxH * imgRatio;
      offX = (boxW - drawW) * 0.5;
      offY = 0;
    }
    return [boxX + offX + u * drawW, boxY + offY + v * drawH];
  }

  function getImgDrawBox(targetW, targetH) {
    const wsImg = document.getElementById('windshield-img');
    const natW = (wsImg && wsImg.naturalWidth) || 1120;
    const natH = (wsImg && wsImg.naturalHeight) || 630;
    const boxX = -0.02 * targetW;
    const boxY = -0.04 * targetH;
    const boxW = 1.04 * targetW;
    const boxH = 1.08 * targetH;
    const imgRatio = natW / natH;
    const boxRatio = boxW / boxH;
    let drawW, drawH, offX, offY;
    if (boxRatio > imgRatio) {
      drawW = boxW;
      drawH = boxW / imgRatio;
      offX = 0;
      offY = (boxH - drawH) * 0.55;
    } else {
      drawH = boxH;
      drawW = boxH * imgRatio;
      offX = (boxW - drawW) * 0.5;
      offY = 0;
    }
    return { x: boxX + offX, y: boxY + offY, w: drawW, h: drawH };
  }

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

    if (camCanvas) {
      const cr = camCanvas.getBoundingClientRect();
      if (cr.width && cr.height) {
        camW = cr.width;
        camH = cr.height;
        camCanvas.width = Math.round(camW * dpr);
        camCanvas.height = Math.round(camH * dpr);
        cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
  }
  window.addEventListener('resize', resizeCanvas);

  function drawZoomedPhotoLayer(ctx, img, box, pivotX, pivotY, scale, shiftX, alpha) {
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(pivotX + shiftX, pivotY);
    ctx.scale(scale, scale);
    ctx.translate(-pivotX, -pivotY);
    ctx.drawImage(img, box.x, box.y, box.w, box.h);
    ctx.restore();
  }

  /* Photorealistic infinite coastal highway driving/reversing loop:
     Uses the real Big Sur photograph (windshield.jpg) with mathematically seamless
     dual-layer optical-flow zoom around the vanishing point, clipped strictly above
     the glossy Firenze Red Evoque hood contour, plus subtle depth-matched motion cues. */
  function drawInfiniteRoad() {
    const targetSpeed = (state.engineOn && state.gear === 'D')
      ? 65
      : (state.engineOn && state.gear === 'R')
        ? -14
        : 0;

    roadSpeed += (targetSpeed - roadSpeed) * (targetSpeed === 0 ? 0.085 : 0.048);
    if (Math.abs(roadSpeed) < 0.2 && targetSpeed === 0) roadSpeed = 0;

    updateEngineHumAudio();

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

    const wsImg = document.getElementById('windshield-img');
    const moveAmt = Math.min(1, Math.abs(roadSpeed) / 50);

    // Subtle suspension bounce on the real metallic red hood while driving
    if (wsImg) {
      const terrainBump = state.terrain === 'mud' ? 2.4 : (state.terrain === 'sand' ? 1.5 : (state.terrain === 'grass' ? 1.2 : 0.8));
      const bobY = moveAmt * Math.sin(roadDist * 1.15) * terrainBump;
      const swayX = moveAmt * Math.sin(roadDist * 0.42) * 1.2;
      const zoom = 1 + moveAmt * 0.012;
      wsImg.style.transform = `scale(${zoom}) translate(${swayX.toFixed(2)}px, ${bobY.toFixed(2)}px) rotate(${(state.steerAngle * 0.03).toFixed(2)}deg)`;
    }

    rctx.clearRect(0, 0, cw, ch);
    const sceneAlpha = Math.min(1, Math.abs(roadSpeed) / 7);
    if (sceneAlpha <= 0.01 || !wsImg || !wsImg.complete || !wsImg.naturalWidth) {
      roadCanvas.style.zIndex = '1';
      return;
    }
    roadCanvas.style.zIndex = '2';

    // Advance continuous optical-flow phase & road distance (forward in D, backward in R)
    roadDist += roadSpeed * 0.048;
    zoomPhase += roadSpeed * 0.00019;
    smoothedSteer += (state.steerAngle - smoothedSteer) * 0.1;

    const u = ((zoomPhase % 1) + 1) % 1; // seamless 0..1 loop
    const smooth = u * u * (3 - 2 * u);  // cubic smoothstep crossfade
    const pBack = 0.5 + u * 0.5;         // 0.5 -> 1.0 (outer rushing shell)
    const pFront = u * 0.5;              // 0.0 -> 0.5 (inner emerging shell)
    const scaleBack = Math.pow(1.62, pBack);
    const scaleFront = Math.pow(1.62, pFront);

    // Subtle steering horizontal pan (keeps edges covered because scale >= 1.0)
    const steerShift = -smoothedSteer * cw * 0.0012;
    const baseBox = getImgDrawBox(cw, ch);
    // Anchor zoom right at the highway vanishing point on the top horizon seam
    const [vpImgX] = imgToCanvas(0.518, 0.355);
    const pivotX = vpImgX;
    const pivotY = 0;

    rctx.save();
    // Strictly clip above the glossy Firenze Red Evoque hood contour
    const [, hoodCenterY] = imgToCanvas(0.5, 0.585);
    const [hlX, hlY] = imgToCanvas(0.24, 0.642);
    const [hlEdgeX, hlEdgeY] = imgToCanvas(0.145, 0.72);
    const [hrX, hrY] = imgToCanvas(0.76, 0.642);
    const [hrEdgeX, hrEdgeY] = imgToCanvas(0.855, 0.72);

    rctx.beginPath();
    rctx.moveTo(0, 0);
    rctx.lineTo(cw, 0);
    rctx.lineTo(cw, ch);
    rctx.lineTo(hrEdgeX, ch);
    rctx.quadraticCurveTo(hrEdgeX, hrEdgeY, hrX, hrY);
    rctx.quadraticCurveTo(cw * 0.64, hoodCenterY, cw * 0.5, hoodCenterY);
    rctx.quadraticCurveTo(cw * 0.36, hoodCenterY, hlX, hlY);
    rctx.quadraticCurveTo(hlEdgeX, hlEdgeY, hlEdgeX, ch);
    rctx.lineTo(0, ch);
    rctx.closePath();
    rctx.clip();

    // Fade entire motion layer smoothly from static parked photo
    rctx.globalAlpha = sceneAlpha;

    // Subtle micro-bounce matching hood suspension (inverted slightly for real camera inertia)
    const camBounceY = -moveAmt * Math.sin(roadDist * 1.15) * 1.1;

    // 1. Mathematically seamless dual-phase optical-flow photo zoom!
    rctx.save();
    rctx.translate(0, camBounceY);
    // Keep subtle safe base scale on front layer so steering pan never exposes side border
    const panBack = steerShift * pBack;
    const panFront = steerShift * pFront;
    drawZoomedPhotoLayer(rctx, wsImg, baseBox, pivotX, pivotY, Math.max(1.04, scaleBack), panBack, 1.0);
    drawZoomedPhotoLayer(rctx, wsImg, baseBox, pivotX, pivotY, Math.max(1.04, scaleFront), panFront, smooth);
    rctx.restore();

    // 2. Subtle wet asphalt dark contrast when raining
    if (state.rainOn) {
      rctx.fillStyle = 'rgba(20, 36, 52, 0.18)';
      rctx.fillRect(0, 0, cw, ch);
    }

    // 3. Subtle passing dappled cloud/tree shadow bands & road speed marks aligned to the real photo lanes!
    const roadShift = ((roadDist * 0.085) % 1 + 1) % 1;
    const vpX = pivotX + steerShift * 0.4;
    const laneBotY = ch * 0.96;

    // Soft sweeping sunlight/shadow pass across tarmac for realistic depth velocity
    for (let s = 0; s < 3; s++) {
      const t = (roadShift + s / 3) % 1;
      const p = Math.pow(t, 2.25);
      const sy = p * laneBotY;
      const sh = 6 + p * 28;
      const grad = rctx.createLinearGradient(0, sy - sh, 0, sy + sh);
      grad.addColorStop(0, 'rgba(12, 18, 24, 0)');
      grad.addColorStop(0.5, `rgba(12, 18, 24, ${0.12 * sceneAlpha * Math.min(1, p * 2)})`);
      grad.addColorStop(1, 'rgba(12, 18, 24, 0)');
      rctx.fillStyle = grad;
      rctx.fillRect(0, sy - sh, cw, sh * 2);
    }

    // Crisp perspective-matched Botts' dots, subtle passing yellow/white glints, and guardrail post flashes
    const numMarks = 10;
    for (let i = 0; i < numMarks; i++) {
      const t = (((roadDist * 0.14 + i / numMarks) % 1) + 1) % 1;
      const p = Math.pow(t, 2.35);
      if (p < 0.05) continue;
      const pNext = Math.pow(Math.min(1, t + 0.025), 2.35);
      const y = p * laneBotY;
      const yN = pNext * laneBotY;
      const alpha = sceneAlpha * Math.min(1, p * 2.2) * (1 - Math.max(0, (p - 0.85) / 0.15));

      // Real photo lane positions matched from windshield.jpg:
      // double yellow: vp 0.50 -> bot 0.36; left white: vp 0.45 -> bot 0.0; right white: vp 0.54 -> bot 0.72
      const yelX = vpX + (cw * 0.35 - vpX) * p;
      const rEdgeX = vpX + (cw * 0.72 - vpX) * p;
      const rEdgeXN = vpX + (cw * 0.72 - vpX) * pNext;
      const lEdgeX = vpX + (cw * -0.04 - vpX) * p;
      const lEdgeXN = vpX + (cw * -0.04 - vpX) * pNext;

      // Reflective amber road studs along the photo's double yellow line
      rctx.fillStyle = `rgba(255, 214, 92, ${0.72 * alpha})`;
      rctx.beginPath();
      rctx.arc(yelX, y, 0.9 + p * 2.8, 0, Math.PI * 2);
      rctx.fill();

      // Subtle motion shimmer ticks along white shoulder lines
      rctx.strokeStyle = `rgba(255, 255, 255, ${0.42 * alpha})`;
      rctx.lineWidth = 0.8 + p * 2.4;
      rctx.beginPath();
      rctx.moveTo(rEdgeX, y);
      rctx.lineTo(rEdgeXN, yN);
      rctx.moveTo(lEdgeX, y);
      rctx.lineTo(lEdgeXN, yN);
      rctx.stroke();

      // Subtle rushing steel highlight / reflector pulse along the right guardrail
      const railX = vpX + (cw * 0.96 - vpX) * p;
      rctx.fillStyle = `rgba(255, 232, 165, ${0.38 * alpha})`;
      rctx.fillRect(railX, y - 3 - p * 12, 1.2 + p * 3.5, 2 + p * 4);
    }

    // 4. Subtle radial motion blur edge streaks above 42 km/h in D
    if (roadSpeed > 42) {
      const sAlpha = Math.min(0.22, (roadSpeed - 42) / 110);
      rctx.strokeStyle = `rgba(255, 255, 255, ${sAlpha})`;
      rctx.lineWidth = 1.3;
      for (let k = 0; k < 6; k++) {
        const t = (k / 6 + roadDist * 0.09) % 1;
        const side = k % 2 === 0 ? -1 : 1;
        const sy = ch * (0.14 + t * 0.7);
        const sx = side < 0 ? cw * (0.02 + t * 0.04) : cw * (0.98 - t * 0.04);
        rctx.beginPath();
        rctx.moveTo(sx, sy);
        rctx.lineTo(sx - side * (16 + t * 24), sy - 2 - t * 4);
        rctx.stroke();
      }
    }

    // 5. Subtle backup light ambiance along bottom when reversing in R
    if (roadSpeed < -1) {
      const revGrad = rctx.createLinearGradient(0, ch * 0.5, 0, ch);
      revGrad.addColorStop(0, 'rgba(200, 235, 255, 0)');
      revGrad.addColorStop(1, `rgba(210, 240, 255, ${0.14 * sceneAlpha})`);
      rctx.fillStyle = revGrad;
      rctx.fillRect(0, ch * 0.5, cw, ch * 0.5);
    }

    rctx.restore();
  }

  /* Live Dynamic Rear-View Camera: real photo asphalt scrolling backward in R + curved guidelines & sonar arcs */
  function drawRearCamera() {
    if (!cctx || !camCanvas || state.screenTab !== 'camera') return;
    if (camW < 10 || camH < 10) {
      resizeCanvas();
      if (camW < 10 || camH < 10) return;
    }

    const labelEl = document.getElementById('cam-label');
    if (labelEl) {
      if (state.engineOn && state.gear === 'R') {
        labelEl.textContent = `倒車顯影 · R 檔 (${Math.round(Math.abs(roadSpeed))} km/h)`;
      } else {
        labelEl.textContent = state.engineOn ? `後方攝影機 · ${state.gear} 檔` : '後方攝影機 · 待機中';
      }
    }

    cctx.clearRect(0, 0, camW, camH);
    const wsImg = document.getElementById('windshield-img');

    if (wsImg && wsImg.complete && wsImg.naturalWidth) {
      // Sample the pure coastal highway area of windshield.jpg (above the red hood!)
      const natW = wsImg.naturalWidth;
      const natH = wsImg.naturalHeight;
      const srcY = natH * 0.34;
      const srcH = natH * 0.25;
      const u = (((-zoomPhase) % 1) + 1) % 1;
      const smooth = u * u * (3 - 2 * u);
      const sBack = Math.pow(1.48, 0.5 + u * 0.5);
      const sFront = Math.pow(1.48, u * 0.5);
      const drawCamPhoto = (scale, alpha) => {
        cctx.save();
        cctx.globalAlpha = alpha;
        cctx.filter = 'brightness(0.76) contrast(1.1) saturate(0.75)';
        cctx.translate(camW * 0.5 - smoothedSteer * 0.25, camH * 0.14);
        cctx.scale(scale, scale);
        cctx.drawImage(wsImg, 0, srcY, natW, srcH, -camW * 0.5, -camH * 0.14, camW, camH);
        cctx.restore();
      };
      drawCamPhoto(sBack, 1.0);
      drawCamPhoto(sFront, smooth);
    } else {
      cctx.fillStyle = '#1b242e';
      cctx.fillRect(0, 0, camW, camH);
    }

    // Subtle cool night/rear-cam tint & bumper shadow at bottom
    cctx.fillStyle = 'rgba(10, 18, 28, 0.28)';
    cctx.fillRect(0, 0, camW, camH);

    // Rear bumper arc silhouette in Firenze Red at very bottom
    cctx.fillStyle = '#6c161b';
    cctx.beginPath();
    cctx.ellipse(camW * 0.5, camH + camH * 0.16, camW * 0.58, camH * 0.24, 0, Math.PI, Math.PI * 2);
    cctx.fill();
    cctx.strokeStyle = 'rgba(255, 190, 185, 0.28)';
    cctx.lineWidth = 1.2;
    cctx.stroke();

    // Dynamic curved trajectory parking guidelines responding to state.steerAngle
    const bend = state.steerAngle * (camW * 0.0085);
    const botL = camW * 0.24;
    const botR = camW * 0.76;
    const topL = camW * 0.38 + bend;
    const topR = camW * 0.62 + bend;
    const topY = camH * 0.24;
    const botY = camH * 0.94;

    const ptOnCurve = (x0, x1, t) => {
      const cx = (x0 + x1) * 0.5 + bend * 0.35;
      const u = 1 - t;
      return [
        u * u * x0 + 2 * u * t * cx + t * t * x1,
        u * u * botY + 2 * u * t * ((botY + topY) * 0.5) + t * t * topY
      ];
    };

    const drawRail = (x0, x1) => {
      const segs = [
        { a: 0.0, b: 0.32, col: '#ff3b30', w: 3 },
        { a: 0.34, b: 0.66, col: '#ffab2e', w: 2.5 },
        { a: 0.68, b: 1.0, col: '#22d37a', w: 2.2 }
      ];
      segs.forEach((s) => {
        cctx.strokeStyle = s.col;
        cctx.lineWidth = s.w;
        cctx.beginPath();
        for (let k = 0; k <= 8; k++) {
          const [px, py] = ptOnCurve(x0, x1, s.a + (s.b - s.a) * (k / 8));
          if (k === 0) cctx.moveTo(px, py);
          else cctx.lineTo(px, py);
        }
        cctx.stroke();
      });
    };
    drawRail(botL, topL);
    drawRail(botR, topR);

    [
      { t: 0.32, col: '#ff3b30', dash: [] },
      { t: 0.66, col: '#ffab2e', dash: [5, 4] },
      { t: 0.99, col: '#22d37a', dash: [] }
    ].forEach((bar) => {
      const [lx, ly] = ptOnCurve(botL, topL, bar.t);
      const [rx, ry] = ptOnCurve(botR, topR, bar.t);
      cctx.save();
      cctx.strokeStyle = bar.col;
      cctx.lineWidth = 2;
      cctx.setLineDash(bar.dash);
      cctx.beginPath();
      cctx.moveTo(lx, ly);
      cctx.lineTo(rx, ry);
      cctx.stroke();
      cctx.restore();
    });

    // Pulsing rear parking sonar arcs when actively reversing in R
    if (state.engineOn && state.gear === 'R') {
      const pulse = (performance.now() * 0.0024) % 1;
      [0, 0.33, 0.66].forEach((off, idx) => {
        const phase = (pulse + off) % 1;
        const r = 10 + phase * 26;
        cctx.strokeStyle = idx === 0 ? `rgba(255, 69, 58, ${0.88 * (1 - phase)})` : `rgba(255, 171, 46, ${0.78 * (1 - phase)})`;
        cctx.lineWidth = 2.2;
        cctx.beginPath();
        cctx.arc(camW * 0.5, camH * 0.98, r, Math.PI * 1.18, Math.PI * 1.82);
        cctx.stroke();
      });
    }

    // Subtle fisheye dark lens vignette
    const vig = cctx.createRadialGradient(camW * 0.5, camH * 0.5, camW * 0.25, camW * 0.5, camH * 0.5, camW * 0.62);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.48)');
    cctx.fillStyle = vig;
    cctx.fillRect(0, 0, camW, camH);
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
    drawRearCamera();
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
    const isParking = state.wiperMode === 0 && state.autoWipeCount === 0;
    const shouldMove = state.wiperMode > 0 || state.autoWipeCount > 0 || wiperAngle > 0.001;
    if (shouldMove) {
      if (isParking) {
        // Returning silently to parked position and stopping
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
          if (!isParking && lastSwishSide !== 1) { playWiperSwish(); lastSwishSide = 1; }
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
    const cockpit = document.querySelector('.cockpit-unified');
    if (cockpit) cockpit.classList.toggle('engine-off', !state.engineOn);

    document.getElementById('hud-engine-dot').classList.toggle('on', state.engineOn);
    const btnEngine = document.getElementById('btn-engine');
    btnEngine.classList.toggle('running', state.engineOn);
    btnEngine.classList.toggle('start-invite', !state.engineOn);
    btnEngine.setAttribute('aria-label', state.engineOn ? 'ENGINE 運行中，點擊 STOP 熄火' : 'ENGINE 已熄火，點擊 START 發動');
    document.getElementById('rotary-shifter').classList.toggle('risen', state.engineOn);
    document.getElementById('rotary-shifter').textContent = state.gear;

    document.querySelectorAll('.gear-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gear === state.gear);
    });
    document.getElementById('cluster-gear').textContent = state.gear;

    const rpmDeg = state.engineOn ? (state.gear === 'D' ? -24 : state.gear === 'R' ? -55 : -82) : -125;
    document.getElementById('needle-rpm').style.transform = `rotate(${rpmDeg}deg)`;

    const wsImg = document.getElementById('windshield-img');
    wsImg.classList.toggle('driving', false); // suspension bob driven smoothly by drawInfiniteRoad()
    if (Math.abs(roadSpeed) < 0.2) {
      wsImg.style.transform = `scale(1) rotate(${(state.steerAngle * 0.03).toFixed(2)}deg)`;
    }
    document.getElementById('sunglasses-tint').classList.toggle('on', state.sunglassesOn);
    document.getElementById('flashlight-beam').classList.toggle('on', state.flashlightOn);
    document.getElementById('terrain-tint').style.background = TERRAIN_INFO[state.terrain].tint;

    const on = state.engineOn && state.climatePower;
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
    document.getElementById('btn-recirc').classList.toggle('on-amber', state.engineOn && state.recirc);
    document.getElementById('btn-fdefrost').classList.toggle('on-amber', state.engineOn && state.frontDefrost);
    document.getElementById('btn-rdefrost').classList.toggle('on-amber', state.engineOn && state.rearDefrost);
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

    document.querySelectorAll('.terrain-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.terrain === state.terrain);
    });

    document.getElementById('sig-l').classList.toggle('active', state.engineOn && state.signal === 'L');
    document.getElementById('sig-r').classList.toggle('active', state.engineOn && state.signal === 'R');
    syncBlinkerTimer();
    syncReverseBeep();
    syncRadioTimer();

    const wiperNames = ['雨刷: 關', '雨刷: 慢', '雨刷: 快'];
    document.getElementById('stalk-status').textContent = state.washerActive ? '噴水清潔中!' : wiperNames[state.wiperMode];
    document.getElementById('stalk-down').classList.toggle('active', state.engineOn && state.wiperMode > 0);
    document.getElementById('cluster-sub').textContent =
      state.washerActive ? 'WASH' : state.wiperMode > 0 ? `WIPER ${state.wiperMode}` : (on ? `${state.driverTemp}°C` : 'EVOQUE');

    document.getElementById('steering-wheel').style.transform = `rotate(${state.steerAngle}deg)`;
    document.getElementById('panel-right').classList.toggle('gb-open', state.gloveboxOpen);
    document.getElementById('gb-sun').classList.toggle('active', state.sunglassesOn);
    document.getElementById('gb-flash').classList.toggle('active', state.flashlightOn);

    document.getElementById('home-ac').textContent = on ? `${state.driverTemp}°C · ${state.fanLevel}格` : '已關閉';
    document.getElementById('home-gear').textContent = `${state.gear} 檔`;
    document.getElementById('home-engine').textContent = state.engineOn ? '已啟動' : '未點火';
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
    if (state.screenTab === 'camera') {
      requestAnimationFrame(resizeCanvas);
    }

    const tr = TRACKS[state.radioTrack];
    document.getElementById('radio-station').textContent = tr.name;
    document.getElementById('radio-sub').textContent = tr.sub;
    document.getElementById('radio-play').textContent = state.engineOn && state.radioPlaying ? '⏸' : '▶';
    document.getElementById('radio-play').classList.toggle('active', state.engineOn && state.radioPlaying);
  }

  /* =========================================================
     ACTIONS & EVENTS
     ========================================================= */
  function requireEngine(actionLabel) {
    if (state.engineOn) return true;
    playLockedChime();
    const btnEngine = document.getElementById('btn-engine');
    if (btnEngine) {
      btnEngine.classList.remove('hint-flash');
      void btnEngine.offsetWidth;
      btnEngine.classList.add('hint-flash');
      setTimeout(() => btnEngine.classList.remove('hint-flash'), 950);
    }
    showToast(`🔑 請先按「ENGINE START」發動引擎，才能${actionLabel}！`);
    return false;
  }

  function triggerWasherUp() {
    if (!requireEngine('噴水清潔')) return;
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
    if (!requireEngine('開雨刷')) return;
    const arm = document.getElementById('stalk-arm');
    arm.classList.remove('flick-up');
    arm.classList.add('flick-down');
    state.wiperMode = (state.wiperMode + 1) % 3;
    if (state.wiperMode === 1) {
      playClick(760 + state.wiperMode * 160, 0.06, 0.2);
      wiperMoving = true;
      wiperPauseFrames = 0;
      showToast('撥桿往下（第 1 下）：🌧 雨刷慢刷');
    } else if (state.wiperMode === 2) {
      playClick(760 + state.wiperMode * 160, 0.06, 0.2);
      wiperMoving = true;
      wiperPauseFrames = 0;
      showToast('撥桿往下（第 2 下）：🌧 雨刷快刷');
    } else {
      // 3rd press: STOP cleanly, silence spray/swish audio immediately, park quietly
      state.autoWipeCount = 0;
      state.washerActive = false;
      sprayFrames = 0;
      sprayParticles = [];
      wiperPauseFrames = 0;
      wiperMoving = false;
      if (wiperAngle > 0.001) wiperDir = -1;
      stopSprayNow();
      playClick(420, 0.05, 0.14);
      showToast('撥桿往下（第 3 下）：雨刷已停止');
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
        // Full clean shutdown of all ignition-dependent systems & sounds (keep hazard lights available!)
        state.gear = 'P';
        state.climatePower = false;
        state.autoMode = false;
        state.acOn = false;
        state.fanLevel = 0;
        state.recirc = false;
        state.frontDefrost = false;
        state.rearDefrost = false;
        state.prevClimateBeforeDefrost = null;
        state.autoStartedClimateByAC = false;
        state.signal = null;
        state.wiperMode = 0;
        state.autoWipeCount = 0;
        state.washerActive = false;
        sprayFrames = 0;
        sprayParticles = [];
        wiperPauseFrames = 0;
        wiperMoving = false;
        if (wiperAngle > 0.001) wiperDir = -1;
        state.radioPlaying = false;
        state.steerAngle = 0;
        stopFanNodeNow();
        stopRadioNow();
        stopSprayNow();
        stopEngineHumNow();
        playClick(300, 0.16, 0.24);
        showToast('引擎已熄火，所有系統已關閉並切回 P 檔');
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
      if (!requireEngine('開啟空調')) return;
      state.prevClimateBeforeDefrost = null;
      state.autoStartedClimateByAC = false;
      if (state.autoMode && state.climatePower && state.driverTemp === 23 && state.fanLevel === 2) {
        state.climatePower = false;
        state.autoMode = false;
        state.acOn = false;
        state.fanLevel = 0;
        state.frontDefrost = false;
        stopFanNodeNow();
        playClick(460, 0.07, 0.16);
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
      if (!requireEngine('開啟冷氣')) return;
      playClick(920, 0.055, 0.2);
      if (!state.climatePower) {
        state.climatePower = true;
        state.acOn = true;
        state.autoStartedClimateByAC = true;
        if (state.fanLevel === 0) state.fanLevel = 2;
      } else {
        state.acOn = !state.acOn;
        if (!state.acOn && state.autoStartedClimateByAC && !state.autoMode && !state.frontDefrost) {
          state.climatePower = false;
          state.fanLevel = 0;
          state.autoStartedClimateByAC = false;
          stopFanNodeNow();
        }
      }
      showToast(state.acOn ? '❄ A/C 冷氣開啟' : 'A/C 冷氣關閉');
      render();
    });

    document.getElementById('btn-recirc').addEventListener('click', () => {
      if (!requireEngine('切換循環')) return;
      state.recirc = !state.recirc;
      playClick(state.recirc ? 820 : 480, 0.05, 0.16);
      showToast(state.recirc ? '車內循環開啟' : '車外空氣循環（已切換）');
      render();
    });

    document.getElementById('btn-fdefrost').addEventListener('click', () => {
      if (!requireEngine('開啟前除霧')) return;
      state.frontDefrost = !state.frontDefrost;
      if (state.frontDefrost) {
        state.prevClimateBeforeDefrost = {
          climatePower: state.climatePower,
          fanLevel: state.fanLevel,
          autoMode: state.autoMode,
          acOn: state.acOn
        };
        state.climatePower = true;
        state.autoMode = false;
        if (state.fanLevel < 4) state.fanLevel = 4;
        playClick(860, 0.05, 0.18);
        showToast('前擋除霧開啟（風量提升至 4 格以上）');
      } else {
        // Restore prior climate state so turning off front defrost immediately stops blower sound if it wasn't on before
        const prev = state.prevClimateBeforeDefrost;
        state.prevClimateBeforeDefrost = null;
        if (prev) {
          state.climatePower = prev.climatePower;
          state.fanLevel = prev.fanLevel;
          state.autoMode = prev.autoMode;
          state.acOn = prev.acOn;
        } else {
          state.climatePower = false;
          state.fanLevel = 0;
          state.autoMode = false;
          state.acOn = false;
        }
        if (!state.climatePower || state.fanLevel === 0) {
          stopFanNodeNow();
        }
        stopHtmlSfx();
        playClick(440, 0.05, 0.14);
        showToast('前擋除霧關閉（風扇音效已停止）');
      }
      render();
    });

    document.getElementById('btn-rdefrost').addEventListener('click', () => {
      if (!requireEngine('開啟後除霧')) return;
      state.rearDefrost = !state.rearDefrost;
      if (!state.rearDefrost) {
        stopHtmlSfx();
        playClick(420, 0.05, 0.12);
        showToast('後擋除霧關閉');
      } else {
        playClick(800, 0.05, 0.18);
        showToast('後擋除霧開啟');
      }
      render();
    });

    document.getElementById('btn-rain').addEventListener('click', () => {
      state.rainOn = !state.rainOn;
      playClick(680, 0.06, 0.18);
      showToast(state.rainOn ? '🌧 開始下雨了！發動後可撥動雨刷' : '☀ 天氣放晴囉');
      render();
    });

    document.getElementById('btn-audio-short').addEventListener('click', () => {
      if (!requireEngine('開啟音響')) return;
      state.screenTab = 'radio';
      state.radioPlaying = !state.radioPlaying;
      syncRadioTimer();
      playClick(state.radioPlaying ? 960 : 480, 0.05, 0.16);
      showToast(state.radioPlaying ? '🎵 音響播放中' : '音響已停止');
      render();
    });

    document.getElementById('temp-l-minus').addEventListener('click', () => {
      if (!requireEngine('調整溫度')) return;
      state.climatePower = true; state.autoMode = false;
      state.driverTemp = Math.max(16, state.driverTemp - 1);
      playClick(700, 0.045, 0.18); render();
    });
    document.getElementById('temp-l-plus').addEventListener('click', () => {
      if (!requireEngine('調整溫度')) return;
      state.climatePower = true; state.autoMode = false;
      state.driverTemp = Math.min(28, state.driverTemp + 1);
      playClick(940, 0.045, 0.18); render();
    });
    document.getElementById('temp-r-minus').addEventListener('click', () => {
      if (!requireEngine('調整溫度')) return;
      state.climatePower = true; state.autoMode = false;
      state.passengerTemp = Math.max(16, state.passengerTemp - 1);
      playClick(700, 0.045, 0.18); render();
    });
    document.getElementById('temp-r-plus').addEventListener('click', () => {
      if (!requireEngine('調整溫度')) return;
      state.climatePower = true; state.autoMode = false;
      state.passengerTemp = Math.min(28, state.passengerTemp + 1);
      playClick(940, 0.045, 0.18); render();
    });

    document.getElementById('fan-minus').addEventListener('click', () => {
      if (!requireEngine('調整風量')) return;
      state.autoMode = false;
      state.prevClimateBeforeDefrost = null;
      state.fanLevel = Math.max(0, state.fanLevel - 1);
      if (state.fanLevel === 0) {
        state.climatePower = false;
        state.autoStartedClimateByAC = false;
        stopFanNodeNow();
      }
      playClick(640, 0.05, 0.16);
      showToast(state.fanLevel === 0 ? '風量已關閉' : `風量：${state.fanLevel} 格`);
      render();
    });
    document.getElementById('fan-plus').addEventListener('click', () => {
      if (!requireEngine('調整風量')) return;
      state.climatePower = true; state.autoMode = false;
      state.prevClimateBeforeDefrost = null;
      state.fanLevel = Math.min(7, state.fanLevel + 1);
      playClick(960, 0.05, 0.18);
      showToast(`風量：${state.fanLevel} 格`);
      render();
    });

    document.querySelectorAll('.gear-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextGear = btn.dataset.gear;
        if (!state.engineOn) {
          if (nextGear === 'P') {
            showToast('目前已在 P 駐車檔（未點火）');
            return;
          }
          requireEngine(`打入 ${nextGear} 檔開車`);
          return;
        }
        state.gear = nextGear;
        playClick(560, 0.07, 0.22);
        if (state.gear === 'R') {
          state.screenTab = 'camera';
          showToast('已切換到 R 倒車檔 · 倒車顯影啟動');
        } else if (state.gear === 'D') {
          showToast('已切換到 D 前進檔，出發囉！');
        } else if (state.gear === 'N') {
          showToast('已切換到 N 空檔');
        } else {
          showToast('已切回 P 駐車檔');
        }
        render();
      });
    });

    document.querySelectorAll('.terrain-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!requireEngine('切換地形模式')) return;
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
      if (!requireEngine('播放音樂')) return;
      state.radioPlaying = !state.radioPlaying;
      syncRadioTimer();
      playClick(state.radioPlaying ? 880 : 480, 0.05, 0.16);
      showToast(state.radioPlaying ? '🎵 音樂播放中' : '音樂已暫停');
      render();
    });
    document.getElementById('radio-next').addEventListener('click', () => {
      if (!requireEngine('切換頻道')) return;
      state.radioTrack = (state.radioTrack + 1) % TRACKS.length;
      playClick(1020, 0.05, 0.18);
      render();
    });

    document.getElementById('sig-l').addEventListener('click', () => {
      if (!requireEngine('開啟左轉燈')) return;
      state.signal = state.signal === 'L' ? null : 'L';
      if (!state.signal && !state.hazardOn) playClick(460, 0.04, 0.12);
      showToast(state.signal === 'L' ? '◀ 左轉方向燈' : '左轉方向燈關閉');
      render();
    });
    document.getElementById('sig-r').addEventListener('click', () => {
      if (!requireEngine('開啟右轉燈')) return;
      state.signal = state.signal === 'R' ? null : 'R';
      if (!state.signal && !state.hazardOn) playClick(460, 0.04, 0.12);
      showToast(state.signal === 'R' ? '▶ 右轉方向燈' : '右轉方向燈關閉');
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
      if (!requireEngine('轉動方向盤')) return;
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
