/**
 * Shared audio + speech layer.
 *
 * Both builds use it: the co-op client (app.js, socket.io) and the offline
 * solo mission (solo.js). Sounds are synthesised with the Web Audio API, so
 * there are no media files to ship or preload.
 *
 * Every public method starts with an `isAudioEnabled()` check so the caller
 * can keep its own mute flag.
 */
(function () {
  class SoundFX {
    /** @param {() => boolean} [isEnabled] mute flag getter (defaults to always on) */
    constructor(isEnabled) {
      this.ctx = null;
      this.isEnabled = typeof isEnabled === 'function' ? isEnabled : () => true;
    }

    init() {
      if (!this.ctx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) this.ctx = new AudioContext();
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    }

    playRadioStatic() {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const duration = 0.22;
      const bufferSize = this.ctx.sampleRate * duration;
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.4));
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass'; filter.frequency.value = 1800; filter.Q.value = 2.5;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.35, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + duration);
      noise.connect(filter); filter.connect(gain); gain.connect(this.ctx.destination);
      noise.start();
    }

    playRogerBeep() {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1350, this.ctx.currentTime);
      osc.frequency.setValueAtTime(1750, this.ctx.currentTime + 0.06);
      gain.gain.setValueAtTime(0.18, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.14);
      osc.connect(gain); gain.connect(this.ctx.destination);
      osc.start(); osc.stop(this.ctx.currentTime + 0.14);
    }

    playSpringTension(frequency = 400) {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(Math.min(1200, Math.max(200, frequency)), this.ctx.currentTime);
      gain.gain.setValueAtTime(0.08, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.05);
      osc.connect(gain); gain.connect(this.ctx.destination);
      osc.start(); osc.stop(this.ctx.currentTime + 0.05);
    }

    playSuccessChime() {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5, E5, G5, C6
      notes.forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const startTime = this.ctx.currentTime + idx * 0.08;
        gain.gain.setValueAtTime(0.2, startTime);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.4);
        osc.connect(gain); gain.connect(this.ctx.destination);
        osc.start(startTime); osc.stop(startTime + 0.4);
      });
    }

    // 10ms click
    playClick() {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const duration = 0.012;
      const bufferSize = Math.max(1, Math.floor(this.ctx.sampleRate * duration));
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
      const click = this.ctx.createBufferSource();
      click.buffer = buffer;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
      click.connect(gain); gain.connect(this.ctx.destination);
      click.start();
    }

    // Filtered noise loop; volume and pitch track the crate's speed
    setupFrictionLoop() {
      this.init(); if (!this.ctx) return;
      if (this.frictionSrc) return;
      const dur = 1.2;
      const size = Math.floor(this.ctx.sampleRate * dur);
      const buf = this.ctx.createBuffer(1, size, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < size; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.04 * white) / 1.04; // brown-ish noise, softer than pure white
        d[i] = last * 4.5;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass'; filter.frequency.value = 320; filter.Q.value = 0.9;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter); filter.connect(gain); gain.connect(this.ctx.destination);
      src.start();
      this.frictionSrc = src;
      this.frictionFilter = filter;
      this.frictionGain = gain;
    }

    // speed: crate vx in px/s; surfaceType: 'ice' | 'sand' | 'wood'
    updateFriction(speed, surfaceType) {
      if (!this.isEnabled() || !this.frictionGain || !this.ctx) return;
      const now = this.ctx.currentTime;
      const surfaceBrightness = surfaceType === 'ice' ? 0.45 : surfaceType === 'sand' ? 1.3 : 1.0;
      const v = Math.min(600, Math.abs(speed));
      const vol = Math.min(0.22, (v / 600) * 0.22);
      this.frictionGain.gain.setTargetAtTime(vol, now, 0.08);
      this.frictionFilter.frequency.setTargetAtTime(240 + v * 1.4 * surfaceBrightness, now, 0.08);
    }

    stopFriction() {
      if (this.frictionGain && this.ctx) this.frictionGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
    }

    playTargetSnap() {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const t = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1900, t);
      osc.frequency.exponentialRampToValueAtTime(950, t + 0.07);
      gain.gain.setValueAtTime(0.2, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(gain); gain.connect(this.ctx.destination);
      osc.start(t); osc.stop(t + 0.09);
    }

    playErrorThud() {
      if (!this.isEnabled()) return;
      this.init(); if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(140, this.ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(45, this.ctx.currentTime + 0.35);
      gain.gain.setValueAtTime(0.3, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + 0.35);
      osc.connect(gain); gain.connect(this.ctx.destination);
      osc.start(); osc.stop(this.ctx.currentTime + 0.35);
    }
  }

  /**
   * Read an English text aloud (CLIL pronunciation support).
   * @param {string} text
   * @param {() => boolean} [isEnabled]
   */
  function speakText(text, isEnabled) {
    if (typeof isEnabled === 'function' && !isEnabled()) return;
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = 0.85;
    utterance.pitch = 1.0;
    const voices = window.speechSynthesis.getVoices();
    const enVoice = voices.find(v => /^en(-|_)US/i.test(v.lang)) ||
                    voices.find(v => /^en(-|_)GB/i.test(v.lang)) ||
                    voices.find(v => v.lang && v.lang.toLowerCase().startsWith('en'));
    if (enVoice) utterance.voice = enVoice;
    window.speechSynthesis.speak(utterance);
  }

  window.SoundFX = SoundFX;
  window.speakText = speakText;
})();
