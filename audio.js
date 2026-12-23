// ==========================================================================
// ROBO-HUD // Web Audio API 科幻合成音效引擎（零外部音频依赖）
// ==========================================================================
window.RoboAudio = (() => {
  let ctx = null;
  let muted = false;

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function playTone({ freq = 440, endFreq = null, type = 'sine', duration = 0.12, gain = 0.08, delay = 0 }) {
    const c = ensureCtx();
    if (!c) return;
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  return {
    setMuted(flag) { muted = !!flag; },
    isMuted() { return muted; },

    // 清脆电子按键音
    click() {
      playTone({ freq: 880, endFreq: 1240, type: 'triangle', duration: 0.055, gain: 0.05 });
    },

    // 切题空间滑动扫频
    switchCard() {
      playTone({ freq: 320, endFreq: 680, type: 'sine', duration: 0.09, gain: 0.04 });
    },

    // 答对：随连击数升调的能量和弦
    correct(combo = 1) {
      const step = Math.min(combo - 1, 10);
      const base = 523.25 * Math.pow(1.059463, step); // C5 起按半音阶爬升
      playTone({ freq: base, type: 'triangle', duration: 0.14, gain: 0.08, delay: 0 });
      playTone({ freq: base * 1.25, type: 'sine', duration: 0.18, gain: 0.08, delay: 0.055 });
      playTone({ freq: base * 1.5, type: 'sine', duration: 0.24, gain: 0.07, delay: 0.11 });
      if (combo >= 5) {
        playTone({ freq: base * 2, type: 'triangle', duration: 0.26, gain: 0.055, delay: 0.14 });
      }
    },

    // 答错：低频机甲警戒双蜂鸣
    wrong() {
      playTone({ freq: 195, endFreq: 130, type: 'sawtooth', duration: 0.14, gain: 0.075, delay: 0 });
      playTone({ freq: 155, endFreq: 95, type: 'sawtooth', duration: 0.18, gain: 0.075, delay: 0.13 });
    },

    // 交卷/升级凯旋琶音
    fanfare() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((f, i) => {
        playTone({ freq: f, type: 'triangle', duration: 0.28, gain: 0.075, delay: i * 0.08 });
      });
    }
  };
})();
