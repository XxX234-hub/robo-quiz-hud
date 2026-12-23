// ==========================================================================
// ROBO-HUD // 双层 Canvas 激光雷达星场 + 能量粒子爆发 + 3D 卡片物理引擎
// ==========================================================================
window.RoboFX = (() => {
  let bgCanvas, bgCtx, fxCanvas, fxCtx;
  let width = 0, height = 0, dpr = 1;
  let lowMotion = false;
  let mouse = { x: 0.5, y: 0.5 };
  let radarAngle = 0;
  let pulseRadius = 0;

  // 背景星场与神经节点
  const bgNodes = [];
  // 顶层爆发粒子与冲击波
  const bursts = [];
  const rings = [];

  function init() {
    bgCanvas = document.getElementById('bg-canvas');
    fxCanvas = document.getElementById('fx-canvas');
    if (!bgCanvas || !fxCanvas) return;
    bgCtx = bgCanvas.getContext('2d');
    fxCtx = fxCanvas.getContext('2d');

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', (e) => {
      mouse.x = e.clientX / Math.max(1, width);
      mouse.y = e.clientY / Math.max(1, height);
    });

    // 初始化背景漂浮科技粒子
    const count = Math.min(72, Math.max(36, Math.floor((window.innerWidth * window.innerHeight) / 24000)));
    bgNodes.length = 0;
    for (let i = 0; i < count; i++) {
      bgNodes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.38,
        vy: (Math.random() - 0.5) * 0.38,
        r: Math.random() * 1.8 + 0.8,
        alpha: Math.random() * 0.5 + 0.25
      });
    }

    requestAnimationFrame(loop);
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    [bgCanvas, fxCanvas].forEach((c) => {
      if (!c) return;
      c.width = width * dpr;
      c.height = height * dpr;
      c.style.width = width + 'px';
      c.style.height = height + 'px';
    });
    if (bgCtx) bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (fxCtx) fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawBackground() {
    if (!bgCtx) return;
    bgCtx.clearRect(0, 0, width, height);

    // 1. 微妙透视网格
    const gridSize = 64;
    const offsetX = lowMotion ? 0 : (mouse.x - 0.5) * -16;
    const offsetY = lowMotion ? 0 : (mouse.y - 0.5) * -16;
    bgCtx.strokeStyle = 'rgba(0, 240, 255, 0.032)';
    bgCtx.lineWidth = 1;
    bgCtx.beginPath();
    for (let x = (offsetX % gridSize); x < width; x += gridSize) {
      bgCtx.moveTo(x, 0);
      bgCtx.lineTo(x, height);
    }
    for (let y = (offsetY % gridSize); y < height; y += gridSize) {
      bgCtx.moveTo(0, y);
      bgCtx.lineTo(width, y);
    }
    bgCtx.stroke();

    // 2. 右下角大型激光雷达脉冲扫描
    const cx = width * 0.82 + (lowMotion ? 0 : (mouse.x - 0.5) * -22);
    const cy = height * 0.78 + (lowMotion ? 0 : (mouse.y - 0.5) * -22);
    const maxR = Math.min(width, height) * 0.44;

    bgCtx.save();
    bgCtx.translate(cx, cy);

    // 同心圆标尺
    for (let i = 1; i <= 4; i++) {
      bgCtx.beginPath();
      bgCtx.arc(0, 0, (maxR / 4) * i, 0, Math.PI * 2);
      bgCtx.strokeStyle = 'rgba(0, 240, 255, 0.07)';
      bgCtx.lineWidth = 1;
      bgCtx.stroke();
    }
    // 十字刻度
    bgCtx.beginPath();
    bgCtx.moveTo(-maxR, 0); bgCtx.lineTo(maxR, 0);
    bgCtx.moveTo(0, -maxR); bgCtx.lineTo(0, maxR);
    bgCtx.strokeStyle = 'rgba(0, 240, 255, 0.05)';
    bgCtx.stroke();

    if (!lowMotion) {
      // 雷达扫描扇形余晖
      radarAngle = (radarAngle + 0.011) % (Math.PI * 2);
      const sweepSpan = 0.65;
      const steps = 14;
      for (let s = 0; s < steps; s++) {
        const a0 = radarAngle - (s / steps) * sweepSpan;
        const a1 = radarAngle - ((s + 1) / steps) * sweepSpan;
        bgCtx.beginPath();
        bgCtx.moveTo(0, 0);
        bgCtx.arc(0, 0, maxR, a1, a0);
        bgCtx.closePath();
        bgCtx.fillStyle = `rgba(0, 240, 255, ${(1 - s / steps) * 0.065})`;
        bgCtx.fill();
      }
      // 扫描前沿亮线
      bgCtx.beginPath();
      bgCtx.moveTo(0, 0);
      bgCtx.lineTo(Math.cos(radarAngle) * maxR, Math.sin(radarAngle) * maxR);
      bgCtx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
      bgCtx.lineWidth = 1.6;
      bgCtx.stroke();

      // 脉冲扩散圆环
      pulseRadius = (pulseRadius + 0.9) % maxR;
      const pAlpha = (1 - pulseRadius / maxR) * 0.22;
      bgCtx.beginPath();
      bgCtx.arc(0, 0, pulseRadius, 0, Math.PI * 2);
      bgCtx.strokeStyle = `rgba(0, 255, 157, ${pAlpha})`;
      bgCtx.lineWidth = 1.5;
      bgCtx.stroke();
    }
    bgCtx.restore();

    // 3. 粒子星场与神经网络连线
    for (let i = 0; i < bgNodes.length; i++) {
      const n = bgNodes[i];
      if (!lowMotion) {
        n.x += n.vx;
        n.y += n.vy;
        if (n.x < 0) n.x = width;
        if (n.x > width) n.x = 0;
        if (n.y < 0) n.y = height;
        if (n.y > height) n.y = 0;
      }

      bgCtx.beginPath();
      bgCtx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      bgCtx.fillStyle = `rgba(0, 240, 255, ${n.alpha})`;
      bgCtx.fill();

      // 与附近粒子连线
      for (let j = i + 1; j < bgNodes.length; j++) {
        const m = bgNodes[j];
        const dx = n.x - m.x;
        const dy = n.y - m.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 130) {
          bgCtx.beginPath();
          bgCtx.moveTo(n.x, n.y);
          bgCtx.lineTo(m.x, m.y);
          bgCtx.strokeStyle = `rgba(0, 240, 255, ${(1 - dist / 130) * 0.11})`;
          bgCtx.lineWidth = 0.8;
          bgCtx.stroke();
        }
      }
    }
  }

  function drawFX() {
    if (!fxCtx) return;
    fxCtx.clearRect(0, 0, width, height);

    // 绘制扩散冲击波圆环
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      r.radius += r.speed;
      r.alpha *= 0.91;
      if (r.alpha < 0.02) {
        rings.splice(i, 1);
        continue;
      }
      fxCtx.beginPath();
      fxCtx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      fxCtx.strokeStyle = r.color.replace('ALPHA', r.alpha.toFixed(3));
      fxCtx.lineWidth = r.width;
      fxCtx.stroke();
    }

    // 绘制能量粒子
    for (let i = bursts.length - 1; i >= 0; i--) {
      const p = bursts[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.96;
      p.vy = p.vy * 0.96 + p.gravity;
      p.life -= p.decay;
      if (p.life <= 0) {
        bursts.splice(i, 1);
        continue;
      }
      fxCtx.save();
      fxCtx.globalAlpha = Math.max(0, p.life);
      fxCtx.fillStyle = p.color;
      fxCtx.shadowColor = p.color;
      fxCtx.shadowBlur = 10;
      fxCtx.beginPath();
      fxCtx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
      fxCtx.fill();
      fxCtx.restore();
    }
  }

  function loop() {
    drawBackground();
    drawFX();
    requestAnimationFrame(loop);
  }

  // 答对粒子爆发
  function burstSuccess(x, y, combo = 1) {
    if (lowMotion) return;
    const cx = x || width * 0.55;
    const cy = y || height * 0.5;
    const count = Math.min(48, 20 + combo * 4);
    const palette = combo >= 5
      ? ['#00f0ff', '#00ff9d', '#ffb800', '#a855f7']
      : ['#00ff9d', '#00f0ff', '#7df9ff'];

    rings.push({ x: cx, y: cy, radius: 12, speed: 6.5, alpha: 0.8, width: 2.5, color: 'rgba(0, 255, 157, ALPHA)' });
    if (combo >= 5) {
      rings.push({ x: cx, y: cy, radius: 4, speed: 9.5, alpha: 0.75, width: 2, color: 'rgba(255, 184, 0, ALPHA)' });
    }

    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed = Math.random() * 6.5 + 2.4;
      bursts.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1.2,
        gravity: 0.08,
        size: Math.random() * 3.2 + 1.8,
        color: palette[i % palette.length],
        life: 1,
        decay: Math.random() * 0.022 + 0.018
      });
    }
  }

  // 答错红色警报碎片
  function burstError(x, y) {
    if (lowMotion) return;
    const cx = x || width * 0.55;
    const cy = y || height * 0.5;
    rings.push({ x: cx, y: cy, radius: 10, speed: 5, alpha: 0.7, width: 2, color: 'rgba(255, 59, 92, ALPHA)' });
    for (let i = 0; i < 16; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * 4.5 + 1.5;
      bursts.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        gravity: 0.12,
        size: Math.random() * 2.6 + 1.4,
        color: i % 2 === 0 ? '#ff3b5c' : '#ff8fa3',
        life: 0.9,
        decay: 0.032
      });
    }
  }

  // 绑定 3D 卡片视差倾斜与动态炫光
  function bindCardTilt(cardEl) {
    if (!cardEl) return;
    cardEl.addEventListener('mousemove', (e) => {
      if (lowMotion || window.innerWidth < 768) return;
      const rect = cardEl.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width;
      const py = (e.clientY - rect.top) / rect.height;
      const rotY = (px - 0.5) * 6.5;
      const rotX = (0.5 - py) * 5.5;
      cardEl.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
      cardEl.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
      cardEl.style.setProperty('--my', (py * 100).toFixed(1) + '%');
    });
    cardEl.addEventListener('mouseleave', () => {
      cardEl.style.transform = 'rotateX(0deg) rotateY(0deg)';
    });
  }

  // 霓虹飘字（+XP / COMBO OVERDRIVE）
  function spawnCallout(x, y, text, hot = false) {
    if (lowMotion) return;
    const el = document.createElement('div');
    el.className = `float-callout ${hot ? 'hot' : ''}`;
    el.textContent = text;
    el.style.left = (x || window.innerWidth * 0.55) + 'px';
    el.style.top = (y || window.innerHeight * 0.45) + 'px';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  return {
    init,
    setLowMotion(flag) {
      lowMotion = !!flag;
      document.body.classList.toggle('low-motion', lowMotion);
    },
    isLowMotion() { return lowMotion; },
    burstSuccess,
    burstError,
    bindCardTilt,
    spawnCallout
  };
})();
