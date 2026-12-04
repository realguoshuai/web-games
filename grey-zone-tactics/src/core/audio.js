/**
 * Web Audio 程序化音效合成：零外部音频文件、零依赖。
 *
 * 约定：
 *  - 使用标准 AudioContext，首次用户手势时懒创建并 resume；
 *  - 无 AudioContext 环境（如 Node 无头测试）安全静默，不抛异常；
 *  - 实时读取 store.get().settings.sound 与 volume。
 */

/**
 * @param {{ store?: { get: () => { settings: { sound: boolean, volume: number } } } }} [opts]
 */
export function createAudio({ store = null } = {}) {
  let ctx = null;
  let noiseBuf = null;

  function ensureContext() {
    if (ctx) return ctx;
    const Ctor = globalThis.AudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
    return ctx;
  }

  /** 在首次用户手势中调用，解除浏览器自动播放静音限制 */
  function unlock() {
    const c = ensureContext();
    if (!c) return;
    if (c.state === 'suspended') {
      c.resume().catch(() => {});
    }
  }

  function getNoiseBuffer(c) {
    if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf;
    const len = Math.floor(c.sampleRate * 0.5);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBuf = buf;
    return buf;
  }

  function readVolume() {
    if (!store) return 0.5;
    const set = store.get()?.settings;
    if (!set || !set.sound) return 0;
    const v = Number(set.volume);
    if (!Number.isFinite(v) || v <= 0) return 0;
    return Math.min(1, v);
  }

  /** 简单单音包络（支持频率滑音） */
  function tone(c, masterVol, { type = 'sine', f0, f1 = f0, dur, delay = 0, gain = 0.25 }) {
    const t0 = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    }
    const peak = Math.max(0.0001, gain * masterVol);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + Math.min(0.01, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  /** 滤波噪声包络（枪声 / 爆炸 / 擦过风声） */
  function noise(c, masterVol, { dur, delay = 0, gain = 0.25, filterType = 'lowpass', freq = 1200, freqEnd = freq }) {
    const t0 = c.currentTime + delay;
    const src = c.createBufferSource();
    src.buffer = getNoiseBuffer(c);

    const filter = c.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, t0);
    if (freqEnd !== freq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t0 + dur);
    }

    const g = c.createGain();
    const peak = Math.max(0.0001, gain * masterVol);
    g.gain.setValueAtTime(peak, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(filter);
    filter.connect(g);
    g.connect(c.destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  /**
   * 播放命名音效。
   * @param {string} name
   */
  function play(name) {
    const vol = readVolume();
    if (vol <= 0) return;
    const c = ensureContext();
    if (!c) return;
    if (c.state === 'suspended') {
      c.resume().catch(() => {});
    }

    switch (name) {
      case 'step':
        tone(c, vol, { type: 'triangle', f0: 150, f1: 90, dur: 0.045, gain: 0.12 });
        break;

      case 'shot':
        noise(c, vol, { dur: 0.11, gain: 0.36, filterType: 'bandpass', freq: 1800, freqEnd: 420 });
        tone(c, vol, { type: 'sawtooth', f0: 320, f1: 75, dur: 0.09, gain: 0.22 });
        break;

      case 'hit':
        tone(c, vol, { type: 'triangle', f0: 190, f1: 65, dur: 0.11, gain: 0.3 });
        break;

      case 'crit':
        tone(c, vol, { type: 'sawtooth', f0: 520, f1: 980, dur: 0.09, gain: 0.22 });
        tone(c, vol, { type: 'triangle', f0: 260, f1: 75, dur: 0.16, delay: 0.04, gain: 0.32 });
        break;

      case 'miss':
        noise(c, vol, { dur: 0.1, gain: 0.14, filterType: 'bandpass', freq: 2400, freqEnd: 900 });
        break;

      case 'boom':
        noise(c, vol, { dur: 0.42, gain: 0.45, filterType: 'lowpass', freq: 900, freqEnd: 110 });
        tone(c, vol, { type: 'sine', f0: 110, f1: 32, dur: 0.38, gain: 0.38 });
        break;

      case 'heal':
        tone(c, vol, { type: 'sine', f0: 523, dur: 0.12, delay: 0, gain: 0.18 });
        tone(c, vol, { type: 'sine', f0: 659, dur: 0.12, delay: 0.07, gain: 0.18 });
        tone(c, vol, { type: 'sine', f0: 784, dur: 0.18, delay: 0.14, gain: 0.2 });
        break;

      case 'death':
        tone(c, vol, { type: 'sawtooth', f0: 220, f1: 55, dur: 0.28, gain: 0.24 });
        break;

      case 'skill':
        tone(c, vol, { type: 'triangle', f0: 380, f1: 620, dur: 0.12, gain: 0.2 });
        break;

      case 'pickup':
        tone(c, vol, { type: 'sine', f0: 587, dur: 0.09, delay: 0, gain: 0.18 });
        tone(c, vol, { type: 'sine', f0: 880, dur: 0.14, delay: 0.06, gain: 0.2 });
        break;

      case 'turnPlayer':
        tone(c, vol, { type: 'triangle', f0: 440, dur: 0.1, delay: 0, gain: 0.16 });
        tone(c, vol, { type: 'triangle', f0: 554, dur: 0.14, delay: 0.07, gain: 0.18 });
        break;

      case 'turnEnemy':
        tone(c, vol, { type: 'triangle', f0: 280, dur: 0.11, delay: 0, gain: 0.16 });
        tone(c, vol, { type: 'triangle', f0: 210, dur: 0.16, delay: 0.08, gain: 0.18 });
        break;

      case 'ui':
        tone(c, vol, { type: 'sine', f0: 620, f1: 520, dur: 0.04, gain: 0.1 });
        break;

      case 'victory':
        tone(c, vol, { type: 'triangle', f0: 523, dur: 0.14, delay: 0, gain: 0.22 });
        tone(c, vol, { type: 'triangle', f0: 659, dur: 0.14, delay: 0.1, gain: 0.22 });
        tone(c, vol, { type: 'triangle', f0: 784, dur: 0.16, delay: 0.2, gain: 0.22 });
        tone(c, vol, { type: 'triangle', f0: 1046, dur: 0.28, delay: 0.32, gain: 0.25 });
        break;

      case 'defeat':
        tone(c, vol, { type: 'sawtooth', f0: 294, dur: 0.18, delay: 0, gain: 0.18 });
        tone(c, vol, { type: 'sawtooth', f0: 247, dur: 0.2, delay: 0.15, gain: 0.18 });
        tone(c, vol, { type: 'sawtooth', f0: 196, dur: 0.34, delay: 0.32, gain: 0.2 });
        break;

      default:
        break;
    }
  }

  return { unlock, play };
}
