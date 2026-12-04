/**
 * 东方仙侠 Web Audio 零素材合成音效器。
 * 静音或无 AudioContext 环境安全静默，不抛异常。
 */

export function createAudio(getSettings) {
  let ctx = null;
  let lastOrbAt = 0;

  function ensure() {
    const s = getSettings();
    if (!s.sound || s.volume <= 0) return null;
    if (typeof AudioContext === 'undefined') return null;
    if (!ctx) ctx = new AudioContext();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq0, freq1, dur, type = 'sine', gainMul = 0.25, delay = 0) {
    const ac = ensure();
    if (!ac) return;
    const vol = (getSettings().volume ?? 0.7) * gainMul;
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq0, t0);
    if (freq1 !== freq0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq1), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function noise(dur, gainMul = 0.18, highpass = 1200) {
    const ac = ensure();
    if (!ac) return;
    const vol = (getSettings().volume ?? 0.7) * gainMul;
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource();
    src.buffer = buf;
    const flt = ac.createBiquadFilter();
    flt.type = 'highpass';
    flt.frequency.value = highpass;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(ac.destination);
    src.start();
  }

  return {
    unlock() {
      ensure();
    },
    play(name, extra = 0) {
      switch (name) {
        case 'sword':
          tone(880, 420, 0.09, 'triangle', 0.12);
          noise(0.05, 0.07, 2600);
          break;
        case 'thunder':
          noise(0.18, 0.22, 420);
          tone(220, 58, 0.22, 'sawtooth', 0.16);
          break;
        case 'blade':
          noise(0.11, 0.18, 900);
          tone(340, 110, 0.13, 'sawtooth', 0.14);
          break;
        case 'hit':
          tone(200, 95, 0.05, 'triangle', 0.09);
          break;
        case 'crit':
          tone(660, 1180, 0.1, 'triangle', 0.16);
          break;
        case 'orb': {
          const now = Date.now();
          if (now - lastOrbAt < 45) return;
          lastOrbAt = now;
          const step = Math.min(8, extra);
          const scale = [523, 587, 659, 784, 880, 1046, 1175, 1318, 1568];
          tone(scale[step], scale[step] * 1.12, 0.08, 'sine', 0.11);
          break;
        }
        case 'dash':
          noise(0.12, 0.14, 1500);
          tone(420, 740, 0.12, 'sine', 0.1);
          break;
        case 'hurt':
          tone(160, 62, 0.16, 'sawtooth', 0.22);
          break;
        case 'levelup':
          tone(523, 523, 0.22, 'sine', 0.18, 0);
          tone(659, 659, 0.24, 'sine', 0.18, 0.07);
          tone(784, 784, 0.34, 'triangle', 0.22, 0.14);
          break;
        case 'realm':
          tone(392, 392, 0.4, 'sine', 0.22, 0);
          tone(523, 523, 0.45, 'triangle', 0.22, 0.1);
          tone(784, 784, 0.65, 'sine', 0.26, 0.2);
          break;
        case 'boss':
          tone(110, 72, 0.55, 'sawtooth', 0.24, 0);
          tone(82, 55, 0.7, 'triangle', 0.26, 0.18);
          break;
        case 'ui':
          tone(620, 760, 0.06, 'sine', 0.1);
          break;
        default:
          break;
      }
    },
  };
}
