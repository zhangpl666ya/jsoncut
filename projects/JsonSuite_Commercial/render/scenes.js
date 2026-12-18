/* JsonCut × JsonSound Commercial 60fps Deterministic Animation Engine */
(() => {
  'use strict';

  const FPS = 60;
  const BPM = 128;
  const BEAT_SEC = 60 / BPM;       // 0.46875s
  const BAR_SEC = BEAT_SEC * 4;    // 1.875s

  // Real audio envelope injected by Playwright or fetched locally
  let ENV = null;

  // Deterministic PRNG for consistent particles across workers
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Easing & spring utilities
  const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const invLerp = (a, b, v) => clamp((v - a) / (b - a));
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
  const easeInCubic = (t) => Math.pow(clamp(t), 3);
  const easeOutExpo = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
  const easeInOutQuart = (t) => {
    t = clamp(t);
    return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
  };
  const easeOutBack = (t, s = 1.45) => {
    t = clamp(t);
    const u = t - 1;
    return 1 + (s + 1) * u * u * u + s * u * u;
  };
  function spring(elapsed, stiffness = 220, damping = 18) {
    if (elapsed <= 0) return 0;
    const w0 = Math.sqrt(stiffness);
    const zeta = damping / (2 * w0);
    if (zeta < 1) {
      const wd = w0 * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * w0 * elapsed) * (Math.cos(wd * elapsed) + (zeta * w0 / wd) * Math.sin(wd * elapsed));
    }
    return 1 - Math.exp(-w0 * elapsed) * (1 + w0 * elapsed);
  }

  // Audio helpers
  function getAudio(frame) {
    if (!ENV) {
      const t = frame / FPS;
      const beatFrac = (t % BEAT_SEC) / BEAT_SEC;
      const pulse = Math.exp(-beatFrac * 6);
      return {
        master: pulse * 0.6,
        drums: pulse,
        bass: pulse * 0.7,
        sub: pulse * 0.5,
        piano: 0.4,
        brass: 0.3,
        strings: 0.4,
        fx: 0.1,
        bands: new Array(24).fill(0.35),
      };
    }
    const idx = clamp(Math.floor(frame), 0, ENV.totalFrames - 1);
    return {
      master: ENV.master[idx] || 0,
      drums: (ENV.stems.drums && ENV.stems.drums[idx]) || 0,
      bass: (ENV.stems.bass && ENV.stems.bass[idx]) || 0,
      sub: (ENV.stems.sub && ENV.stems.sub[idx]) || 0,
      piano: (ENV.stems.piano && ENV.stems.piano[idx]) || 0,
      brass: (ENV.stems.brass && ENV.stems.brass[idx]) || 0,
      strings: (ENV.stems.strings && ENV.stems.strings[idx]) || 0,
      fx: (ENV.stems.fx && ENV.stems.fx[idx]) || 0,
      bands: ENV.bands[idx] || new Array(24).fill(0),
    };
  }

  // Brand SVG Icon Factories (unique defs IDs + rect playhead so never clipped across scenes)
  function jsonCutIconSVG(uid, playheadOffset = 0, starScale = 1) {
    const px = 128 + playheadOffset;
    return `
      <svg viewBox="0 0 256 256" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="${uid}_jcBg" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#1E293B"/>
            <stop offset="100%" stop-color="#0B1120"/>
          </linearGradient>
          <linearGradient id="${uid}_jcClip1" x1="68" y1="84" x2="188" y2="84" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#94A3B8" stop-opacity="0.62"/>
            <stop offset="100%" stop-color="#CBD5E1" stop-opacity="0.80"/>
          </linearGradient>
          <linearGradient id="${uid}_jcClip2" x1="68" y1="138" x2="188" y2="138" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#475569" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="#64748B" stop-opacity="0.94"/>
          </linearGradient>
          <filter id="${uid}_jcGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="4" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
        <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#${uid}_jcBg)" stroke="rgba(255,255,255,0.20)" stroke-width="3"/>
        <rect x="14" y="14" width="228" height="228" rx="50" fill="none" stroke="rgba(96,165,250,0.18)" stroke-width="1.5"/>
        <!-- Left Brace -->
        <path d="M68 62 C52 62 46 70 46 86 L46 106 C46 118 40 125 30 128 C40 131 46 138 46 150 L46 170 C46 186 52 194 68 194"
          fill="none" stroke="#F1F5F9" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Right Brace -->
        <path d="M188 62 C204 62 210 70 210 86 L210 106 C210 118 216 125 226 128 C216 131 210 138 210 150 L210 170 C210 186 204 194 188 194"
          fill="none" stroke="#F1F5F9" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Two Timeline Clips split by red playhead -->
        <rect x="74" y="82" width="${Math.max(10, px - 82).toFixed(1)}" height="38" rx="10" fill="url(#${uid}_jcClip1)"/>
        <rect x="${(px + 8).toFixed(1)}" y="82" width="${Math.max(10, 182 - px - 8).toFixed(1)}" height="38" rx="10" fill="url(#${uid}_jcClip1)"/>
        <rect x="74" y="136" width="${Math.max(10, px - 82).toFixed(1)}" height="38" rx="10" fill="url(#${uid}_jcClip2)"/>
        <rect x="${(px + 8).toFixed(1)}" y="136" width="${Math.max(10, 182 - px - 8).toFixed(1)}" height="38" rx="10" fill="url(#${uid}_jcClip2)"/>
        <!-- Iconic Coral Red Playhead (rect with real width so filter never clips!) -->
        <rect x="${(px - 4).toFixed(1)}" y="52" width="8" height="152" rx="4" fill="#EF4444" filter="url(#${uid}_jcGlow)"/>
        <!-- Iconic AI Blue 4-point Star -->
        <g transform="translate(154,66) scale(${starScale.toFixed(3)})">
          <path d="M0 -15 L4.5 -4.5 L15 0 L4.5 4.5 L0 15 L-4.5 4.5 L-15 0 L-4.5 -4.5 Z" fill="#3B82F6" filter="url(#${uid}_jcGlow)"/>
        </g>
      </svg>`;
  }

  function jsonSoundIconSVG(uid, heights = [46, 86, 128, 86, 46], starScale = 1) {
    const xs = [78, 103, 128, 153, 178];
    const cols = ['#CBD5E1', '#94A3B8', '#EF4444', '#94A3B8', '#CBD5E1'];
    const bars = xs.map((x, i) => {
      const h = clamp(heights[i], 20, 146);
      const y = 128 - h / 2;
      const isCenter = i === 2;
      return `<rect x="${x - 7}" y="${y.toFixed(1)}" width="14" height="${h.toFixed(1)}" rx="7" fill="${cols[i]}" ${isCenter ? `filter="url(#${uid}_jsGlow)"` : 'opacity="0.88"'}/>`;
    }).join('');
    return `
      <svg viewBox="0 0 256 256" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="${uid}_jsBg" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#1E293B"/>
            <stop offset="100%" stop-color="#0B1120"/>
          </linearGradient>
          <filter id="${uid}_jsGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="4" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
        <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#${uid}_jsBg)" stroke="rgba(255,255,255,0.20)" stroke-width="3"/>
        <rect x="14" y="14" width="228" height="228" rx="50" fill="none" stroke="rgba(239,68,68,0.18)" stroke-width="1.5"/>
        <!-- Left Brace -->
        <path d="M68 62 C52 62 46 70 46 86 L46 106 C46 118 40 125 30 128 C40 131 46 138 46 150 L46 170 C46 186 52 194 68 194"
          fill="none" stroke="#F1F5F9" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Right Brace -->
        <path d="M188 62 C204 62 210 70 210 86 L210 106 C210 118 216 125 226 128 C216 131 210 138 210 150 L210 170 C210 186 204 194 188 194"
          fill="none" stroke="#F1F5F9" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
        ${bars}
        <g transform="translate(162,64) scale(${starScale.toFixed(3)})">
          <path d="M0 -15 L4.5 -4.5 L15 0 L4.5 4.5 L0 15 L-4.5 4.5 L-15 0 L-4.5 -4.5 Z" fill="#3B82F6" filter="url(#${uid}_jsGlow)"/>
        </g>
      </svg>`;
  }

  // Pre-generate deterministic star/dust particles
  const rng = mulberry32(20261212);
  const DUST = Array.from({ length: 75 }, () => ({
    x: rng() * 1920,
    y: rng() * 1080,
    r: 1.0 + rng() * 2.2,
    vx: (rng() - 0.5) * 18,
    vy: -8 - rng() * 16,
    hue: rng() > 0.5 ? 'blue' : 'red',
    alpha: 0.12 + rng() * 0.35,
  }));

  // Scene 1 chaos fragments (traditional clunky editing UI pieces that implode into { })
  const S1_FRAGMENTS = [
    { x: 240, y: 210, w: 300, h: 68, label: 'Timeline_Track_Final_v9.prproj', tag: 'NOT RESPONDING', col: '#EF4444', rot: -6 },
    { x: 1360, y: 180, w: 280, h: 62, label: 'Keyframes (142) · Manual Drag', tag: 'OFFSET +4f', col: '#F59E0B', rot: 5 },
    { x: 180, y: 740, w: 320, h: 70, label: 'Audio_Beat_Guess_03.wav', tag: 'DESYNC', col: '#F87171', rot: 4 },
    { x: 1410, y: 760, w: 310, h: 68, label: 'Exporting Proxy... 41%', tag: '04:12 LEFT', col: '#64748B', rot: -5 },
    { x: 540, y: 140, w: 230, h: 52, label: 'Subtitle_Layer_Copy', tag: 'CLIPPED', col: '#94A3B8', rot: -3 },
    { x: 1120, y: 840, w: 250, h: 54, label: 'Trim: 00:12:04:19', tag: 'MANUAL', col: '#94A3B8', rot: 3 },
  ];

  // Build static DOM structures once
  function initDOM() {
    // Scene 1 chaos cards
    const s1c = document.getElementById('s1-chaos');
    s1c.innerHTML = S1_FRAGMENTS.map((f, i) => `
      <div id="s1-frag-${i}" class="glass-light mono" style="position:absolute;left:${f.x}px;top:${f.y}px;width:${f.w}px;height:${f.h}px;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;font-size:13px;color:#94A3B8;border-color:rgba(255,255,255,0.08);">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${f.label}</span>
        <span style="font-size:11px;padding:3px 8px;border-radius:6px;background:rgba(255,255,255,0.06);color:${f.col};flex-shrink:0;margin-left:10px;">${f.tag}</span>
      </div>`).join('');

    // Scene 6 5-Step Pipeline
    const steps = [
      { n: '01', name: '循环 Groove', sub: '单轨叠听不打架' },
      { n: '02', name: '旋律 Motif', sub: '真乐器错位呼应' },
      { n: '03', name: '排段落 Form', sub: '动态张力与留白' },
      { n: '04', name: '点缀 Accents', sub: '反镲 · 上扬 · 骤停' },
      { n: '05', name: '成品 Master', sub: '-14 LUFS · 分轨导出' },
    ];
    document.getElementById('s6-steps').innerHTML = steps.map((s, i) => `
      <div id="s6-step-${i}" class="glass-light" style="padding:14px 20px;display:flex;align-items:center;gap:14px;transition:none;">
        <div class="mono" style="width:38px;height:38px;border-radius:10px;background:rgba(255,255,255,0.06);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:15px;color:#94A3B8;" id="s6-step-num-${i}">${s.n}</div>
        <div>
          <div style="font-size:17px;font-weight:800;color:#F8FAFC;">${s.name}</div>
          <div style="font-size:12px;color:#94A3B8;margin-top:2px;">${s.sub}</div>
        </div>
      </div>`).join('');

    // Scene 6 Arrangement Matrix (matches our actual 编曲.json!)
    const layers = [
      { name: '鼓 Drums', color: '#F43F5E', active: [1,1,1,1,1,1,1,1] },
      { name: '橡皮低音 Bass', color: '#F59E0B', active: [1,1,1,1,1,0,1,1] },
      { name: '次低音 Sub', color: '#EA580C', active: [0,1,1,0,1,1,1,1] },
      { name: '闷音扫弦 Funk', color: '#A855F7', active: [0,0,1,1,1,0,1,0] },
      { name: '短切和弦 Chords', color: '#8B5CF6', active: [0,1,1,0,1,1,1,0] },
      { name: '真钢琴 Piano', color: '#3B82F6', active: [1,1,1,1,1,0,1,1] },
      { name: '长号呼 Trombone', color: '#0EA5E9', active: [0,0,1,0,0,0,1,0] },
      { name: '小号应 Trumpet', color: '#22D3EE', active: [0,0,1,0,0,0,1,0] },
      { name: '弦乐短弓 Strings', color: '#10B981', active: [0,0,0,0,1,1,1,0] },
      { name: '弦乐铺底 Pad', color: '#34D399', active: [0,0,0,0,0,0,1,1] },
    ];
    const secLabels = ['S01 前奏', 'S02 亮相', 'S03 热更', 'S04 批注', 'S05 拆层', 'S06 蓄力', 'S07 高潮', 'S08 定版'];
    const headerRow = `
      <div style="display:grid;grid-template-columns:190px repeat(8,1fr);gap:8px;margin-bottom:4px;">
        <div class="mono" style="font-size:12px;color:#64748B;padding-left:6px;">LAYER / SECTION</div>
        ${secLabels.map((lbl, c) => `<div id="s6-colh-${c}" class="mono" style="font-size:12px;color:#94A3B8;text-align:center;font-weight:700;">${lbl}</div>`).join('')}
      </div>`;
    const bodyRows = layers.map((ly, r) => `
      <div style="display:grid;grid-template-columns:190px repeat(8,1fr);gap:8px;flex:1;align-items:center;">
        <div class="mono" style="font-size:14px;color:#CBD5E1;display:flex;align-items:center;gap:10px;padding-left:6px;">
          <span style="width:9px;height:9px;border-radius:3px;background:${ly.color};box-shadow:0 0 8px ${ly.color};"></span>
          <span>${ly.name}</span>
        </div>
        ${ly.active.map((on, c) => `
          <div id="s6-cell-${r}-${c}" data-on="${on}" data-col="${ly.color}"
            style="height:100%;min-height:36px;border-radius:8px;background:${on ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.015)'};border:1px solid rgba(255,255,255,0.06);position:relative;overflow:hidden;">
          </div>`).join('')}
      </div>`).join('');
    document.getElementById('s6-grid').innerHTML = headerRow + bodyRows;
  }

  // Global Background Canvas (Audio-Reactive Obsidian Glass Space)
  const bgCanvas = document.getElementById('bg-canvas');
  const bgCtx = bgCanvas.getContext('2d');
  const fxCanvas = document.getElementById('fx-canvas');
  const fxCtx = fxCanvas.getContext('2d');

  // Impact timestamps for subtle optical beat flashes / shockwaves
  const IMPACT_TIMES = [1.875, 3.75, 7.5, 11.25, 15.0, 18.75, 26.25, 30.0, 33.75, 37.5, 39.375];

  function renderBgAndFx(frame, t, sceneId, a) {
    // 1. Deep Obsidian Gradient
    const g = bgCtx.createLinearGradient(0, 0, 1920, 1080);
    g.addColorStop(0, '#04060B');
    g.addColorStop(0.5, '#080D18');
    g.addColorStop(1, '#05070E');
    bgCtx.fillStyle = g;
    bgCtx.fillRect(0, 0, 1920, 1080);

    // 2. Audio-reactive Volumetric Ambient Orbs
    const drumBoost = a.drums * 0.16;
    const bassBoost = a.bass * 0.14;
    const isDrop = sceneId === 7;
    const isBreath = sceneId === 6 && t >= 29.48;
    const orbMul = isBreath ? 0.25 : isDrop ? 1.45 : 1.0;

    // Blue Orb (left-top drifting)
    const bx = 520 + Math.sin(t * 0.35) * 140;
    const by = 340 + Math.cos(t * 0.28) * 90;
    const br = (520 + drumBoost * 650) * orbMul;
    const gb = bgCtx.createRadialGradient(bx, by, 10, bx, by, br);
    gb.addColorStop(0, `rgba(37, 99, 235, ${(0.20 + drumBoost * 0.7) * orbMul})`);
    gb.addColorStop(0.5, `rgba(14, 165, 233, ${(0.06 + bassBoost * 0.25) * orbMul})`);
    gb.addColorStop(1, 'rgba(5, 7, 12, 0)');
    bgCtx.fillStyle = gb;
    bgCtx.fillRect(0, 0, 1920, 1080);

    // Coral Red Orb (right-bottom drifting)
    const rx = 1420 + Math.cos(t * 0.31) * 130;
    const ry = 760 + Math.sin(t * 0.26) * 85;
    const rr = (480 + bassBoost * 620) * orbMul;
    const gr = bgCtx.createRadialGradient(rx, ry, 10, rx, ry, rr);
    gr.addColorStop(0, `rgba(239, 68, 68, ${(0.16 + bassBoost * 0.65) * orbMul})`);
    gr.addColorStop(0.5, `rgba(244, 63, 94, ${(0.05 + drumBoost * 0.2) * orbMul})`);
    gr.addColorStop(1, 'rgba(5, 7, 12, 0)');
    bgCtx.fillStyle = gr;
    bgCtx.fillRect(0, 0, 1920, 1080);

    // 3. Subtle Linear-style Geometric Grid (slow drift)
    bgCtx.save();
    const gridSize = 64;
    const ox = (t * 14) % gridSize;
    const oy = (t * 8) % gridSize;
    bgCtx.strokeStyle = isBreath ? 'rgba(255,255,255,0.015)' : 'rgba(148,163,184,0.042)';
    bgCtx.lineWidth = 1;
    bgCtx.beginPath();
    for (let x = -gridSize + ox; x < 1920 + gridSize; x += gridSize) {
      bgCtx.moveTo(x, 0); bgCtx.lineTo(x, 1080);
    }
    for (let y = -gridSize + oy; y < 1080 + gridSize; y += gridSize) {
      bgCtx.moveTo(0, y); bgCtx.lineTo(1920, y);
    }
    bgCtx.stroke();
    bgCtx.restore();

    // 4. Floating Micro Stardust
    for (let i = 0; i < DUST.length; i++) {
      const p = DUST[i];
      const px = ((p.x + p.vx * t) % 1920 + 1920) % 1920;
      const py = ((p.y + p.vy * t) % 1080 + 1080) % 1080;
      const al = p.alpha * (0.65 + a.master * 0.7) * (isBreath ? 0.2 : 1);
      bgCtx.fillStyle = p.hue === 'blue' ? `rgba(147,197,253,${al})` : `rgba(253,164,175,${al})`;
      bgCtx.beginPath();
      bgCtx.arc(px, py, p.r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    // 5. Foreground Optical Shockwaves & Impact Flashes on Key Downbeats
    fxCtx.clearRect(0, 0, 1920, 1080);
    for (let i = 0; i < IMPACT_TIMES.length; i++) {
      const dt = t - IMPACT_TIMES[i];
      if (dt >= 0 && dt < 0.55) {
        const isMajor = IMPACT_TIMES[i] === 3.75 || IMPACT_TIMES[i] === 30.0 || IMPACT_TIMES[i] === 37.5;
        const p = dt / 0.55;
        // Expanding thin shockwave ring
        const rad = lerp(60, isMajor ? 1150 : 720, easeOutExpo(p));
        const ringAlpha = (1 - p) * (isMajor ? 0.34 : 0.16);
        fxCtx.save();
        fxCtx.strokeStyle = IMPACT_TIMES[i] === 30.0
          ? `rgba(56, 189, 248, ${ringAlpha})`
          : `rgba(248, 113, 113, ${ringAlpha})`;
        fxCtx.lineWidth = lerp(isMajor ? 4 : 2, 0.5, p);
        fxCtx.beginPath();
        fxCtx.arc(960, 540, rad, 0, Math.PI * 2);
        fxCtx.stroke();

        // Crisp 100ms screen luminance bloom on scene cuts & major drops
        const isCut = IMPACT_TIMES[i] === 3.75 || IMPACT_TIMES[i] === 7.5 || IMPACT_TIMES[i] === 15.0 ||
                      IMPACT_TIMES[i] === 18.75 || IMPACT_TIMES[i] === 26.25 || IMPACT_TIMES[i] === 30.0 || IMPACT_TIMES[i] === 37.5;
        if (isCut && dt < 0.14) {
          const fl = (1 - dt / 0.14) * (IMPACT_TIMES[i] === 30.0 ? 0.28 : isMajor ? 0.18 : 0.13);
          const fg = fxCtx.createRadialGradient(960, 540, 0, 960, 540, 1180);
          fg.addColorStop(0, `rgba(186, 230, 253, ${fl})`);
          fg.addColorStop(1, 'rgba(0,0,0,0)');
          fxCtx.fillStyle = fg;
          fxCtx.fillRect(0, 0, 1920, 1080);
        }
        fxCtx.restore();
      }
    }
  }

  // ==================== SCENE RENDERERS ====================

  // SCENE 1: 0.000s - 3.750s (Bar 1-2)
  function renderScene1(t, a) {
    const local = t; // 0..3.75
    const implosion = easeInOutQuart(invLerp(1.15, 1.85, local));

    // Chaos UI cards floating then imploding into center singularity
    S1_FRAGMENTS.forEach((f, i) => {
      const el = document.getElementById(`s1-frag-${i}`);
      const cx = 960 - f.w / 2;
      const cy = 540 - f.h / 2;
      const driftX = Math.sin(local * 2.1 + i * 1.4) * 14;
      const driftY = Math.cos(local * 1.8 + i * 1.1) * 10;
      const curX = lerp(f.x + driftX, cx, implosion);
      const curY = lerp(f.y + driftY, cy, implosion);
      const sc = lerp(1, 0.06, implosion);
      const op = clamp(invLerp(0.05 + i * 0.08, 0.45 + i * 0.08, local)) * (1 - easeInCubic(invLerp(1.5, 1.86, local)));
      el.style.left = `${curX}px`;
      el.style.top = `${curY}px`;
      el.style.opacity = op.toFixed(3);
      el.style.transform = `scale(${sc.toFixed(3)}) rotate(${(f.rot * (1 + implosion * 2)).toFixed(2)}deg)`;
    });

    // Bar 2.1 (1.875s): Crisp Braces { } Spring Open + Hero Typography
    const heroT = local - 1.875;
    const sp = spring(heroT, 240, 19);
    const outroZoom = easeInCubic(invLerp(3.35, 3.75, local));
    const wrap = document.getElementById('s1-brace-wrap');
    const bl = document.getElementById('s1-brace-l');
    const br = document.getElementById('s1-brace-r');
    const kicker = document.getElementById('s1-kicker');
    const title = document.getElementById('s1-title');
    const sub = document.getElementById('s1-sub');

    if (heroT < -0.05) {
      wrap.style.opacity = '0';
    } else {
      const vis = clamp(invLerp(-0.04, 0.14, heroT));
      const scaleAll = lerp(0.84, 1.0, sp) * lerp(1, 1.24, outroZoom);
      wrap.style.opacity = (vis * (1 - outroZoom * 0.85)).toFixed(3);
      wrap.style.transform = `scale(${scaleAll.toFixed(4)})`;

      const spread = lerp(340, 0, clamp(sp, 0, 1.15));
      bl.style.transform = `translateX(${spread.toFixed(1)}px) scale(${(1 + a.drums * 0.05).toFixed(3)})`;
      br.style.transform = `translateX(${(-spread).toFixed(1)}px) scale(${(1 + a.drums * 0.05).toFixed(3)})`;

      const kP = easeOutExpo(invLerp(0.05, 0.45, heroT));
      const tP = easeOutExpo(invLerp(0.12, 0.62, heroT));
      const sP = easeOutExpo(invLerp(0.35, 0.85, heroT));
      kicker.style.opacity = kP.toFixed(3);
      kicker.style.transform = `translateY(${lerp(18, 0, kP).toFixed(1)}px)`;
      title.style.opacity = tP.toFixed(3);
      title.style.transform = `translateY(${lerp(28, 0, tP).toFixed(1)}px)`;
      sub.style.opacity = sP.toFixed(3);
      sub.style.transform = `translateY(${lerp(18, 0, sP).toFixed(1)}px)`;
    }
  }

  // SCENE 2: 3.750s - 7.500s (Bar 3-4)
  function renderScene2(t, a) {
    const local = t - 3.75; // 0..3.75
    const spL = spring(local, 230, 18);
    const spR = spring(local - 0.05, 230, 18);
    const topP = easeOutExpo(invLerp(-0.02, 0.45, local));

    const top = document.getElementById('s2-top');
    top.style.opacity = lerp(0.85, 1.0, topP).toFixed(3);
    top.style.transform = `translateY(${lerp(-18, 0, topP).toFixed(1)}px)`;

    // Cards slide in crisply from center with subtle 3D perspective & beat breathing (no black fade-out at end!)
    const cCut = document.getElementById('s2-card-cut');
    const cSnd = document.getElementById('s2-card-sound');
    const beatKick = a.drums * 0.022;
    const yawL = lerp(16, 4.5, clamp(spL)) + Math.sin(local * 1.4) * 1.2;
    const yawR = lerp(-16, -4.5, clamp(spR)) - Math.sin(local * 1.4) * 1.2;
    const dxL = lerp(160, 0, spL);
    const dxR = lerp(-160, 0, spR);

    cCut.style.opacity = lerp(0.75, 1.0, easeOutCubic(invLerp(0, 0.16, local))).toFixed(3);
    cCut.style.transform = `perspective(1500px) translateX(${dxL.toFixed(1)}px) rotateY(${yawL.toFixed(2)}deg) scale(${(1 + beatKick).toFixed(4)})`;

    cSnd.style.opacity = lerp(0.75, 1.0, easeOutCubic(invLerp(0, 0.2, local))).toFixed(3);
    cSnd.style.transform = `perspective(1500px) translateX(${dxR.toFixed(1)}px) rotateY(${yawR.toFixed(2)}deg) scale(${(1 + beatKick).toFixed(4)})`;

    // Live animated Icons inside both cards!
    const playheadShift = Math.sin(local * 3.2) * 14;
    const starScale = 1 + a.drums * 0.28;
    document.getElementById('s2-icon-cut').innerHTML = jsonCutIconSVG('s2', playheadShift, starScale);

    const b = a.bands;
    const barH = [
      34 + (b[2] || 0.2) * 72,
      54 + (b[6] || 0.3) * 78,
      78 + a.drums * 66,
      54 + (b[12] || 0.3) * 78,
      34 + (b[18] || 0.2) * 72,
    ];
    document.getElementById('s2-icon-sound').innerHTML = jsonSoundIconSVG('s2', barH, starScale);

    // Connecting Bridge & Traveling Sync Pulses
    const bridgeOp = easeOutExpo(invLerp(0.35, 0.85, local));
    document.getElementById('s2-bridge').style.opacity = bridgeOp.toFixed(3);
    const badge = document.getElementById('s2-center-badge');
    badge.style.opacity = bridgeOp.toFixed(3);
    badge.style.transform = `translate(-50%,-50%) scale(${(lerp(0.6, 1, easeOutBack(invLerp(0.35, 0.85, local))) + a.drums * 0.08).toFixed(3)})`;

    const p1 = (local * 0.85) % 1;
    const p2 = (local * 0.85 + 0.5) % 1;
    const ptOnBridge = (u) => {
      const x = lerp(850, 1070, u);
      const y = 610 + Math.sin(u * Math.PI * 2) * -22;
      return [x, y];
    };
    const [x1, y1] = ptOnBridge(p1);
    const [x2, y2] = ptOnBridge(1 - p2);
    document.getElementById('s2-pulse-1').setAttribute('cx', x1.toFixed(1));
    document.getElementById('s2-pulse-1').setAttribute('cy', y1.toFixed(1));
    document.getElementById('s2-pulse-2').setAttribute('cx', x2.toFixed(1));
    document.getElementById('s2-pulse-2').setAttribute('cy', y2.toFixed(1));
  }

  // SCENE 3: 7.500s - 15.000s (Bar 5-8) — JsonCut 100ms Hot Reload
  function renderScene3(t, a) {
    const local = t - 7.5; // 0..7.5
    const enter = easeOutExpo(invLerp(0, 0.38, local));

    const head = document.getElementById('s3-head');
    head.style.opacity = lerp(0.88, 1.0, enter).toFixed(3);
    head.style.transform = `translateY(${lerp(-16, 0, enter).toFixed(1)}px)`;

    // Crisp cut-in + smooth camera pan/tilt across the 3D dual rig (no soft black fade!)
    const rig = document.getElementById('s3-rig');
    const camRotY = lerp(5.5, -4.5, easeInOutQuart(local / 7.5));
    const camScale = lerp(0.95, 1.02, local / 7.5) * lerp(0.94, 1.0, enter);
    rig.style.opacity = lerp(0.86, 1.0, enter).toFixed(3);
    rig.style.transform = `perspective(1800px) rotateY(${camRotY.toFixed(2)}deg) scale(${camScale.toFixed(4)}) translateY(${lerp(22, 0, enter).toFixed(1)}px)`;

    // 3 live edit milestones synced to musical beats:
    // Edit 1 @ local=1.406s (Bar 5.4): ffmpegFilter color grade
    // Edit 2 @ local=3.281s (Bar 6.4): scale 1.14 + fadeIn
    // Edit 3 @ local=4.687s (Bar 7.3): add subtitle clip "保存即渲染，所见即所得"
    const e1 = invLerp(0.85, 1.45, local);
    const e2 = invLerp(2.65, 3.28, local);
    const e3 = invLerp(4.05, 4.70, local);

    const filterStr = '"eq=contrast=1.18:saturation=1.25"';
    const shownFilter = e1 <= 0 ? '""' : filterStr.slice(0, Math.max(2, Math.floor(filterStr.length * e1)));
    const scaleVal = e2 <= 0 ? '1.00' : lerp(1.0, 1.14, easeOutCubic(e2)).toFixed(2);
    const subFull = '"保存即渲染，所见即所得"';
    const shownSub = e3 <= 0 ? '' : subFull.slice(0, Math.max(1, Math.floor(subFull.length * e3)));

    const activeEdit = e3 > 0 ? 3 : e2 > 0 ? 2 : e1 > 0 ? 1 : 0;
    const lines = [
      `<span class="tk-punc">{</span>`,
      `  <span class="tk-key">"version"</span><span class="tk-punc">:</span> <span class="tk-str">"1.0"</span><span class="tk-punc">,</span>`,
      `  <span class="tk-key">"meta"</span><span class="tk-punc">: {</span> <span class="tk-key">"fps"</span><span class="tk-punc">:</span> <span class="tk-num">60</span><span class="tk-punc">,</span> <span class="tk-key">"width"</span><span class="tk-punc">:</span> <span class="tk-num">1920</span> <span class="tk-punc">},</span>`,
      `  <span class="tk-key">"tracks"</span><span class="tk-punc">: [{</span>`,
      `    <span class="tk-key">"type"</span><span class="tk-punc">:</span> <span class="tk-str">"video"</span><span class="tk-punc">,</span>`,
      `    <span class="tk-key">"clips"</span><span class="tk-punc">: [{</span>`,
      `      <span class="tk-key">"id"</span><span class="tk-punc">:</span> <span class="tk-str">"clip_showcase"</span><span class="tk-punc">,</span>`,
      `      <span class="tk-key">"start"</span><span class="tk-punc">:</span> <span class="tk-num">3.75</span><span class="tk-punc">,</span> <span class="tk-key">"duration"</span><span class="tk-punc">:</span> <span class="tk-num">7.5</span><span class="tk-punc">,</span>`,
      `      <span class="tk-key">"transform"</span><span class="tk-punc">: {</span> <span class="tk-key">"scale"</span><span class="tk-punc">:</span> <span class="tk-num">${scaleVal}</span> <span class="tk-punc">},</span>`,
      `      <span class="tk-key">"ffmpegFilter"</span><span class="tk-punc">:</span> <span class="tk-str">${shownFilter}</span>`,
      `    <span class="tk-punc">}]</span>`,
      `  <span class="tk-punc">}, {</span>`,
      `    <span class="tk-key">"type"</span><span class="tk-punc">:</span> <span class="tk-str">"text"</span><span class="tk-punc">,</span>`,
      `    <span class="tk-key">"clips"</span><span class="tk-punc">: [${e3 > 0 ? '{' : ''}</span>`,
      ...(e3 > 0 ? [
        `      <span class="tk-key">"id"</span><span class="tk-punc">:</span> <span class="tk-str">"txt_hot"</span><span class="tk-punc">,</span>`,
        `      <span class="tk-key">"text"</span><span class="tk-punc">:</span> <span class="tk-str">${shownSub}</span>`,
        `    <span class="tk-punc">}]</span>`,
      ] : [`    <span class="tk-dim">// AI ready to append text track...</span>`, `    <span class="tk-punc">]</span>`]),
      `  <span class="tk-punc">}]</span>`,
      `<span class="tk-punc">}</span>`,
    ];

    const codeBody = document.getElementById('s3-code-body');
    codeBody.innerHTML = lines.map((html, idx) => {
      let cls = 'code-line';
      if (activeEdit === 1 && idx === 9) cls += ' hl-blue';
      if (activeEdit === 2 && idx === 8) cls += ' hl-blue';
      if (activeEdit === 3 && (idx === 14 || idx === 15)) cls += ' hl-green';
      return `<div class="${cls}"><span class="code-ln">${String(idx + 1).padStart(2, '0')}</span><span>${html}</span></div>`;
    }).join('');

    // Energy Beam when each edit saves
    const pulses = [
      { at: 1.48, y: 570, ms: '84ms' },
      { at: 3.30, y: 535, ms: '76ms' },
      { at: 4.72, y: 740, ms: '91ms' },
    ];
    let beamOp = 0, beamU = 0, beamY = 540, activeMs = '84ms', hitFlash = 0;
    for (const p of pulses) {
      const dt = local - p.at;
      if (dt >= 0) activeMs = p.ms;
      if (dt >= 0 && dt < 0.55) {
        beamOp = Math.sin((dt / 0.55) * Math.PI);
        beamU = easeOutExpo(dt / 0.35);
        beamY = p.y;
      }
      if (dt >= 0.16 && dt < 0.85) {
        hitFlash = Math.max(hitFlash, 1 - (dt - 0.16) / 0.69);
      }
    }
    const bPath = document.getElementById('s3-beam-path');
    const bOrb = document.getElementById('s3-beam-orb');
    bPath.setAttribute('d', `M 790 ${beamY} C 845 ${beamY}, 865 560, 910 560`);
    bPath.setAttribute('opacity', (beamOp * 0.85).toFixed(3));
    bOrb.setAttribute('cx', lerp(790, 910, clamp(beamU)).toFixed(1));
    bOrb.setAttribute('cy', lerp(beamY, 560, clamp(beamU)).toFixed(1));
    bOrb.setAttribute('opacity', beamOp.toFixed(3));

    document.getElementById('s3-save-pill').textContent = `SAVED · ${activeMs}`;
    const latBadge = document.getElementById('s3-latency-badge');
    latBadge.textContent = `⚡ HOT RELOAD ${activeMs}`;
    latBadge.style.boxShadow = hitFlash > 0 ? `0 0 ${24 * hitFlash}px rgba(56,189,248,0.8)` : 'none';

    // Render Live Preview Canvas inside JsonCut Window
    const pCanvas = document.getElementById('s3-preview-canvas');
    const pCtx = pCanvas.getContext('2d');
    const gradeOn = easeOutCubic(invLerp(1.55, 2.0, local));
    const zoomVal = lerp(1.0, 1.15, easeOutExpo(invLerp(3.35, 3.85, local)));

    pCtx.save();
    pCtx.fillStyle = '#060A13';
    pCtx.fillRect(0, 0, 940, 400);
    pCtx.translate(470, 200);
    pCtx.scale(zoomVal, zoomVal);
    pCtx.translate(-470, -200);

    // Rich animated geometric showcase inside preview (noticeably more vivid when ffmpegFilter applies!)
    const sat = lerp(38, 86, gradeOn);
    const lig = lerp(24, 52, gradeOn);
    const pg = pCtx.createLinearGradient(0, 0, 940, 400);
    pg.addColorStop(0, `hsl(222, ${sat}%, ${lig * 0.45}%)`);
    pg.addColorStop(0.5, `hsl(204, ${sat}%, ${lig * 0.72}%)`);
    pg.addColorStop(1, `hsl(348, ${sat * 0.9}%, ${lig * 0.55}%)`);
    pCtx.fillStyle = pg;
    pCtx.fillRect(0, 0, 940, 400);

    // Animated kinetic light ribbons inside the preview video
    for (let k = 0; k < 5; k++) {
      pCtx.beginPath();
      const yBase = 85 + k * 56;
      for (let x = 0; x <= 940; x += 20) {
        const y = yBase + Math.sin(x * 0.008 + local * 3.2 + k * 0.9) * (24 + a.drums * 26);
        if (x === 0) pCtx.moveTo(x, y); else pCtx.lineTo(x, y);
      }
      pCtx.strokeStyle = k % 2 === 0
        ? `hsla(202, ${sat + 10}%, ${62 + gradeOn * 14}%, ${0.35 + gradeOn * 0.4})`
        : `hsla(350, ${sat + 10}%, ${62 + gradeOn * 14}%, ${0.28 + gradeOn * 0.35})`;
      pCtx.lineWidth = 3 + gradeOn * 2;
      pCtx.stroke();
    }
    // Center floating product badge inside preview
    pCtx.fillStyle = `rgba(255,255,255,${0.86 + gradeOn * 0.14})`;
    pCtx.font = '800 38px "Noto Sans SC", sans-serif';
    pCtx.textAlign = 'center';
    pCtx.fillText('DECLARATIVE VIDEO ENGINE', 470, 188);
    pCtx.fillStyle = `rgba(186,230,253,${0.6 + gradeOn * 0.35})`;
    pCtx.font = '600 17px "Cascadia Code", monospace';
    pCtx.fillText(`CONTRAST ${lerp(1.0, 1.18, gradeOn).toFixed(2)}  ·  SCALE ${zoomVal.toFixed(2)}x`, 470, 224);
    pCtx.restore();

    // Filter Pill & Subtitle Preview
    const fPill = document.getElementById('s3-filter-pill');
    fPill.style.opacity = gradeOn.toFixed(3);
    const subEl = document.getElementById('s3-preview-sub');
    const subIn = spring(local - 4.82, 260, 18);
    subEl.style.opacity = clamp(invLerp(4.80, 5.05, local)).toFixed(3);
    subEl.style.transform = `translateX(-50%) translateY(${lerp(24, 0, subIn).toFixed(1)}px) scale(${lerp(0.88, 1, subIn).toFixed(3)})`;

    // Highlight changed clips on JsonCut timeline
    const v2 = document.getElementById('s3-clip-v2');
    v2.style.borderColor = hitFlash > 0.1 ? '#38BDF8' : 'rgba(147,197,253,0.45)';
    v2.style.boxShadow = hitFlash > 0.1 ? `0 0 ${26 * hitFlash}px rgba(56,189,248,0.85)` : 'none';
    document.getElementById('s3-clip-v2-tag').textContent = gradeOn > 0.5 ? 'FX + ' + zoomVal.toFixed(2) + 'x' : '1.0x';

    const t1 = document.getElementById('s3-clip-t1');
    t1.style.opacity = clamp(invLerp(4.80, 5.05, local)).toFixed(3);
    t1.style.transform = `scale(${lerp(0.85, 1, subIn).toFixed(3)})`;

    // Timeline audio mini waveform & moving playhead
    const ph = document.getElementById('s3-playhead');
    ph.style.left = `${lerp(90, 910, local / 7.5).toFixed(1)}px`;

    const wCanvas = document.getElementById('s3-tl-wave');
    const wCtx = wCanvas.getContext('2d');
    wCtx.clearRect(0, 0, 840, 36);
    const wf = (ENV && ENV.waveform) || [];
    for (let i = 0; i < 120; i++) {
      const idx = Math.floor((i / 120) * wf.length);
      const amp = wf[idx] || (0.3 + Math.abs(Math.sin(i * 0.4)) * 0.5);
      const h = Math.max(4, amp * 30);
      wCtx.fillStyle = i / 120 < local / 7.5 ? '#F87171' : 'rgba(248,113,113,0.35)';
      wCtx.fillRect(i * 7, (36 - h) / 2, 4, h);
    }
  }

  // SCENE 4: 15.000s - 18.750s (Bar 9-10) — Canvas Pin Annotation & AI Diff Loop
  function renderScene4(t, a) {
    const local = t - 15.0; // 0..3.75
    const enter = easeOutExpo(invLerp(0, 0.35, local));

    document.getElementById('s4-head').style.opacity = lerp(0.88, 1.0, enter).toFixed(3);
    const wrap = document.getElementById('s4-wrap');
    wrap.style.opacity = lerp(0.86, 1.0, enter).toFixed(3);
    wrap.style.transform = `scale(${lerp(0.95, 1.0, enter).toFixed(4)}) translateY(${lerp(18, 0, enter).toFixed(1)}px)`;

    // Timeline inside Scene 4:
    // 0.00 - 0.55s: Cursor flies to top-right card (target around x=965, y=140)
    // 0.55s: Click! Pin drops + ripple + comment bubble + JSON appears
    // 1.875s (Bar 10.1!): AI Scanline sweeps across canvas!
    // 2.05s: Target card smoothly moves 40px inward + font grows + ruler shows "← 40px"
    // 2.20s: Pin turns emerald green ✓ resolved:true + Diff Toast pops up bottom-left!
    const curMove = easeInOutQuart(invLerp(0.08, 0.55, local));
    const curFade = 1 - easeOutCubic(invLerp(1.1, 1.5, local));
    const cur = document.getElementById('s4-cursor');
    cur.style.left = `${lerp(500, 956, curMove).toFixed(1)}px`;
    cur.style.top = `${lerp(450, 148, curMove).toFixed(1)}px`;
    const clickSquish = local >= 0.52 && local < 0.68 ? 0.82 : 1;
    cur.style.transform = `scale(${clickSquish})`;
    cur.style.opacity = (curFade * enter).toFixed(3);

    const pinSp = spring(local - 0.55, 290, 16);
    const resolved = local >= 2.15;
    const pin = document.getElementById('s4-pin');
    pin.style.transform = `scale(${clamp(pinSp, 0, 1.3).toFixed(3)})`;
    const pinDot = document.getElementById('s4-pin-dot');
    const pinRing = document.getElementById('s4-pin-ring');
    pinDot.style.background = resolved ? '#10B981' : '#EF4444';
    pinDot.style.boxShadow = resolved ? '0 0 24px #10B981' : '0 0 24px #EF4444';
    pinDot.textContent = resolved ? '✓' : '1';
    const ringP = ((local - 0.55) % 0.9) / 0.9;
    pinRing.style.borderColor = resolved ? '#34D399' : '#EF4444';
    pinRing.style.transform = `scale(${(0.8 + ringP * 1.4).toFixed(2)})`;
    pinRing.style.opacity = local > 0.55 ? ((1 - ringP) * 0.75).toFixed(3) : '0';

    // Comment Bubble
    const bubP = easeOutExpo(invLerp(0.68, 1.15, local));
    const bub = document.getElementById('s4-bubble');
    bub.style.opacity = bubP.toFixed(3);
    bub.style.transform = `translateY(${lerp(18, 0, bubP).toFixed(1)}px)`;
    bub.style.borderColor = resolved ? 'rgba(52,211,153,0.55)' : 'rgba(248,113,113,0.45)';
    const bState = document.getElementById('s4-bubble-state');
    bState.textContent = resolved ? 'RESOLVED ✓' : 'PENDING';
    bState.style.background = resolved ? 'rgba(16,185,129,0.22)' : 'rgba(239,68,68,0.2)';
    bState.style.color = resolved ? '#6EE7B7' : '#FCA5A5';

    // AI Scanline Sweep @ Bar 10.1 (1.875s)
    const scanP = invLerp(1.80, 2.35, local);
    const scanEl = document.getElementById('s4-scanline');
    scanEl.style.left = `${lerp(-140, 1200, scanP).toFixed(1)}px`;
    scanEl.style.opacity = (scanP > 0 && scanP < 1 ? Math.sin(scanP * Math.PI) * 0.95 : 0).toFixed(3);

    // Target card shifts inward 72px (visual representation of 40px canvas shift) + font grows
    const fixSp = spring(local - 2.02, 210, 19);
    const card = document.getElementById('s4-target-card');
    card.style.right = `${lerp(24, 96, fixSp).toFixed(1)}px`;
    card.style.borderColor = resolved ? 'rgba(52,211,153,0.75)' : 'rgba(248,113,113,0.55)';
    document.getElementById('s4-target-text').style.fontSize = `${lerp(32, 36, clamp(fixSp)).toFixed(1)}px`;
    document.getElementById('s4-coord-tag').textContent = `x: ${Math.round(lerp(340, 300, clamp(fixSp)))}, y: -140`;
    document.getElementById('s4-coord-tag').style.color = resolved ? '#6EE7B7' : '#FBBF24';

    // Ruler "← 40px"
    const ruler = document.getElementById('s4-ruler');
    ruler.style.opacity = clamp(invLerp(2.05, 2.35, local)).toFixed(3);
    ruler.style.width = `${Math.max(4, lerp(0, 72, clamp(fixSp))).toFixed(1)}px`;

    // Diff Toast
    const toastSp = spring(local - 2.25, 240, 20);
    const toast = document.getElementById('s4-diff-toast');
    toast.style.opacity = clamp(invLerp(2.22, 2.48, local)).toFixed(3);
    toast.style.transform = `translateY(${lerp(36, 0, toastSp).toFixed(1)}px)`;

    // Status pill
    const pStat = document.getElementById('s4-pin-status');
    pStat.textContent = resolved ? '✓ AI PATCH APPLIED' : '● PIN MODE ACTIVE';
    pStat.style.background = resolved ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.18)';
    pStat.style.color = resolved ? '#6EE7B7' : '#FCA5A5';
    pStat.style.borderColor = resolved ? 'rgba(52,211,153,0.45)' : 'rgba(239,68,68,0.4)';

    // Right-hand Live JSON Annotations Protocol
    const showJson = local >= 0.62;
    const panel = document.getElementById('s4-json-panel');
    panel.innerHTML = showJson ? `
      <div style="color:#64748B;font-size:13px;margin-bottom:14px;">// Written automatically on canvas click</div>
      <div class="code-line"><span class="tk-key">"annotations"</span><span class="tk-punc">: [{</span></div>
      <div class="code-line">  <span class="tk-key">"id"</span><span class="tk-punc">: </span><span class="tk-str">"pin_01"</span><span class="tk-punc">,</span></div>
      <div class="code-line">  <span class="tk-key">"time"</span><span class="tk-punc">: </span><span class="tk-num">4.2</span><span class="tk-punc">,</span></div>
      <div class="code-line">  <span class="tk-key">"clipId"</span><span class="tk-punc">: </span><span class="tk-str">"txt_headline"</span><span class="tk-punc">,</span></div>
      <div class="code-line hl-blue">  <span class="tk-key">"x"</span><span class="tk-punc">: </span><span class="tk-num">180</span><span class="tk-punc">, </span><span class="tk-key">"y"</span><span class="tk-punc">: </span><span class="tk-num">-140</span><span class="tk-punc">,</span></div>
      <div class="code-line">  <span class="tk-key">"text"</span><span class="tk-punc">: </span><span class="tk-str">"往里收 40px，字号放大"</span><span class="tk-punc">,</span></div>
      <div class="code-line ${resolved ? 'hl-green' : ''}">  <span class="tk-key">"resolved"</span><span class="tk-punc">: </span><span class="tk-bool" style="color:${resolved ? '#34D399' : '#FB7185'};font-weight:800;">${resolved ? 'true' : 'false'}</span></div>
      <div class="code-line"><span class="tk-punc">}]</span></div>
      <div style="margin-top:28px;padding:18px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
        <div style="font-size:12px;color:#94A3B8;margin-bottom:8px;">HUMAN-IN-THE-LOOP STATUS</div>
        <div style="font-size:16px;font-weight:700;color:${resolved ? '#6EE7B7' : '#93C5FD'};">
          ${resolved ? '✦ 批注已闭环 · 支持一键验收或回滚' : '● 等待 AI 读取并精修坐标...'}
        </div>
      </div>` : `<div style="color:#475569;padding:40px 10px;">// Waiting for canvas pin click...</div>`;
  }

  // SCENE 5: 18.750s - 26.250s (Bar 11-14) — JsonSound AI Listening & Stem Separation
  function renderScene5(t, a) {
    const local = t - 18.75; // 0..7.5
    const enter = easeOutExpo(invLerp(0, 0.35, local));

    document.getElementById('s5-head').style.opacity = lerp(0.88, 1.0, enter).toFixed(3);
    const mBox = document.getElementById('s5-master-box');
    mBox.style.opacity = lerp(0.86, 1.0, enter).toFixed(3);
    mBox.style.transform = `scale(${lerp(0.96, 1.0, enter).toFixed(4)}) translateY(${lerp(-14, 0, enter).toFixed(1)}px)`;

    // 1. Master Spectrum + Cyan Bar Lines + Yellow Accent Triangles
    const mc = document.getElementById('s5-master-canvas');
    const ctx = mc.getContext('2d');
    ctx.clearRect(0, 0, 1724, 136);

    const progress = local / 7.5; // spans Bars 11..14 (4 bars = 16 beats)
    const playX = progress * 1724;

    // Beat & Bar Grid Lines
    for (let beat = 0; beat <= 16; beat++) {
      const bx = (beat / 16) * 1724;
      const isBar = beat % 4 === 0;
      ctx.strokeStyle = isBar ? 'rgba(34,211,238,0.85)' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = isBar ? 2.5 : 1;
      ctx.beginPath();
      ctx.moveTo(bx, 22); ctx.lineTo(bx, 136);
      ctx.stroke();
      if (isBar && beat < 16) {
        ctx.fillStyle = '#67E8F9';
        ctx.font = '700 13px "Cascadia Code", monospace';
        ctx.fillText(`BAR ${11 + beat / 4}`, bx + 8, 15);
      }
      // Yellow Accent Triangles on key beats
      if (beat === 0 || beat === 4 || beat === 8 || beat === 12 || beat === 6 || beat === 14) {
        const hit = Math.abs(playX - bx) < 42;
        ctx.fillStyle = hit ? '#FDE047' : 'rgba(251,191,36,0.75)';
        ctx.beginPath();
        ctx.moveTo(bx, 24); ctx.lineTo(bx - 6, 13); ctx.lineTo(bx + 6, 13);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Master waveform bars driven by real audio_env for Bars 11-14 (frames 1125..1575)
    const barCount = 150;
    for (let i = 0; i < barCount; i++) {
      const fIdx = Math.floor(lerp(1125, 1574, i / barCount));
      const val = (ENV && ENV.master[fIdx]) ? ENV.master[fIdx] : 0.4;
      const x = (i / barCount) * 1724;
      const h = Math.max(8, val * 96);
      const passed = x <= playX;
      const g = ctx.createLinearGradient(0, 132 - h, 0, 132);
      if (passed) {
        g.addColorStop(0, '#38BDF8');
        g.addColorStop(0.55, '#3B82F6');
        g.addColorStop(1, '#EF4444');
      } else {
        g.addColorStop(0, 'rgba(148,163,184,0.35)');
        g.addColorStop(1, 'rgba(71,85,105,0.2)');
      }
      ctx.fillStyle = g;
      ctx.fillRect(x, 132 - h, 7.5, h);
    }
    // Live red playhead
    ctx.fillStyle = '#EF4444';
    ctx.fillRect(playX - 1.5, 0, 3, 136);

    // 2. 4 Separated Stem Cards stagger in with 3D spring (stems split on Beats 11.2, 11.4, 12.1, 12.3)
    const stemKeys = ['drums', 'bass', 'piano', 'fx'];
    const stemCols = ['#F43F5E', '#F59E0B', '#3B82F6', '#22D3EE'];
    for (let s = 0; s < 4; s++) {
      const sp = spring(local - (0.18 + s * 0.24), 220, 18);
      const card = document.getElementById(`s5-stem-${s}`);
      const op = clamp(invLerp(0.14 + s * 0.24, 0.45 + s * 0.24, local));
      card.style.opacity = op.toFixed(3);
      card.style.transform = `translateX(${lerp(-64, 0, sp).toFixed(1)}px) scale(${lerp(0.94, 1, clamp(sp)).toFixed(3)})`;

      // Highlight border dynamically when this stem hits hard
      const curEnv = s === 2 ? Math.max(a.piano, a.strings) : a[stemKeys[s]];
      card.style.borderColor = curEnv > 0.45 ? stemCols[s] : 'rgba(255,255,255,0.10)';

      // Draw real stem envelope waveform
      const wc = document.getElementById(`s5-wave-${s}`);
      const wctx = wc.getContext('2d');
      wctx.clearRect(0, 0, 840, 72);
      const nBars = 84;
      for (let i = 0; i < nBars; i++) {
        const fIdx = Math.floor(lerp(1125, 1574, i / nBars));
        let v = 0.15;
        if (ENV && ENV.stems) {
          v = s === 2
            ? Math.max((ENV.stems.piano[fIdx] || 0), (ENV.stems.strings[fIdx] || 0))
            : (ENV.stems[stemKeys[s]][fIdx] || 0);
        }
        const h = Math.max(4, v * 62);
        const x = i * 10;
        const past = (i / nBars) <= progress;
        wctx.fillStyle = past ? stemCols[s] : 'rgba(148,163,184,0.22)';
        wctx.fillRect(x, (72 - h) / 2, 6, h);
      }
      // Mini playhead
      wctx.fillStyle = '#FFFFFF';
      wctx.fillRect(progress * 840, 4, 2, 64);
    }

    // 3. Right .谱.json Sheet Output Card
    const shSp = spring(local - 0.9, 210, 19);
    const shCard = document.getElementById('s5-sheet-card');
    shCard.style.opacity = clamp(invLerp(0.85, 1.25, local)).toFixed(3);
    shCard.style.transform = `translateX(${lerp(56, 0, shSp).toFixed(1)}px)`;

    const curBar = 11 + Math.floor(local / BAR_SEC);
    const curBeat = 1 + Math.floor((local % BAR_SEC) / BEAT_SEC);
    const punchScore = (5.2 + a.drums * 3.8).toFixed(1);
    document.getElementById('s5-sheet-code').innerHTML = `
      <div class="code-line"><span class="tk-punc">{</span></div>
      <div class="code-line">  <span class="tk-key">"bpm"</span><span class="tk-punc">: </span><span class="tk-num">128.0</span><span class="tk-punc">,</span></div>
      <div class="code-line">  <span class="tk-key">"小节"</span><span class="tk-punc">: </span><span class="tk-num">22</span><span class="tk-punc">, </span><span class="tk-key">"每小节拍"</span><span class="tk-punc">: </span><span class="tk-num">4</span><span class="tk-punc">,</span></div>
      <div class="code-line hl-blue">  <span class="tk-key">"当前位置"</span><span class="tk-punc">: </span><span class="tk-str">"${curBar}.${curBeat}"</span><span class="tk-punc">,</span></div>
      <div class="code-line">  <span class="tk-key">"重点"</span><span class="tk-punc">: [{</span></div>
      <div class="code-line">    <span class="tk-key">"在"</span><span class="tk-punc">: </span><span class="tk-str">"${curBar}.1"</span><span class="tk-punc">,</span></div>
      <div class="code-line">    <span class="tk-key">"谁"</span><span class="tk-punc">: </span><span class="tk-str">"${a.drums > 0.55 ? '底鼓+拍手' : '弦乐短弓'}"</span><span class="tk-punc">,</span></div>
      <div class="code-line hl-green">    <span class="tk-key">"抢"</span><span class="tk-punc">: </span><span class="tk-num">${punchScore}</span><span class="tk-punc">, </span><span class="tk-key">"该多大"</span><span class="tk-punc">: </span><span class="tk-str">"重击"</span></div>
      <div class="code-line">  <span class="tk-punc">}],</span></div>
      <div class="code-line">  <span class="tk-key">"拆层"</span><span class="tk-punc">: [</span><span class="tk-str">"鼓"</span><span class="tk-punc">, </span><span class="tk-str">"贝斯"</span><span class="tk-punc">, </span><span class="tk-str">"钢琴"</span><span class="tk-punc">, </span><span class="tk-str">"弦乐"</span><span class="tk-punc">]</span></div>
      <div class="code-line"><span class="tk-punc">}</span></div>`;
  }

  // SCENE 6: 26.250s - 30.000s (Bar 15-16) — Layered Arrangement Matrix & Build-up Breath
  function renderScene6(t, a) {
    const local = t - 26.25; // 0..3.75
    const enter = easeOutExpo(invLerp(0, 0.3, local));

    // Bar 16.4 (local = 3.281s .. 3.750s) matches the exact musical "停" breath pause!
    const breathP = easeOutExpo(invLerp(3.26, 3.45, local));

    document.getElementById('s6-head').style.opacity = (lerp(0.88, 1.0, enter) * (1 - breathP)).toFixed(3);
    document.getElementById('s6-steps').style.opacity = (lerp(0.88, 1.0, enter) * (1 - breathP)).toFixed(3);
    const matCard = document.getElementById('s6-matrix-card');
    matCard.style.opacity = (lerp(0.88, 1.0, enter) * (1 - breathP * 0.9)).toFixed(3);
    matCard.style.transform = `scale(${(lerp(0.95, 1.0, enter) * lerp(1, 0.92, breathP)).toFixed(4)})`;

    // 5-Step Pipeline lights up step-by-step across local 0..3.2s
    const activeStep = Math.min(4, Math.floor(local / 0.62));
    for (let i = 0; i < 5; i++) {
      const st = document.getElementById(`s6-step-${i}`);
      const num = document.getElementById(`s6-step-num-${i}`);
      const on = i <= activeStep;
      const cur = i === activeStep;
      st.style.borderColor = cur ? '#34D399' : on ? 'rgba(59,130,246,0.5)' : 'rgba(255,255,255,0.08)';
      st.style.background = cur
        ? 'linear-gradient(135deg, rgba(16,185,129,0.22), rgba(15,23,42,0.85))'
        : on ? 'rgba(30,58,138,0.28)' : 'rgba(15,21,36,0.65)';
      num.style.background = cur ? '#10B981' : on ? '#2563EB' : 'rgba(255,255,255,0.06)';
      num.style.color = on ? '#FFFFFF' : '#64748B';
    }

    // Matrix cells charge up rapidly column by column synced to 16th-note string build-up!
    const chargeCol = (local / 3.15) * 8.2;
    const lufs = lerp(-19.6, -12.3, clamp(local / 3.2));
    const lufsEl = document.getElementById('s6-lufs');
    lufsEl.textContent = `${lufs.toFixed(1)} LUFS`;
    lufsEl.style.color = lufs > -13.5 ? '#FB7185' : '#34D399';

    for (let c = 0; c < 8; c++) {
      const ch = document.getElementById(`s6-colh-${c}`);
      const colLit = c <= Math.floor(chargeCol);
      ch.style.color = c === 6 && colLit ? '#FB7185' : colLit ? '#93C5FD' : '#475569';
      for (let r = 0; r < 10; r++) {
        const cell = document.getElementById(`s6-cell-${r}-${c}`);
        if (!cell) continue;
        const isOn = cell.dataset.on === '1';
        const col = cell.dataset.col;
        if (isOn && c < chargeCol) {
          const cellProg = clamp(chargeCol - c);
          const pulse = (c === Math.floor(chargeCol) ? 1 : 0.72) + a.drums * 0.25;
          cell.style.background = col;
          cell.style.opacity = (clamp(cellProg * 1.4) * clamp(pulse, 0.4, 1)).toFixed(3);
          cell.style.boxShadow = c === Math.floor(chargeCol) ? `0 0 18px ${col}` : 'none';
          cell.style.borderColor = 'rgba(255,255,255,0.35)';
        } else {
          cell.style.background = isOn ? 'rgba(255,255,255,0.045)' : 'rgba(255,255,255,0.012)';
          cell.style.opacity = '1';
          cell.style.boxShadow = 'none';
          cell.style.borderColor = 'rgba(255,255,255,0.05)';
        }
      }
    }

    // Breath Pause Dramatic Overlay (Bar 16.4: 29.53s - 30.00s)
    const br = document.getElementById('s6-breath');
    br.style.opacity = breathP.toFixed(3);
    const bline = document.getElementById('s6-breath-line');
    const shrink = 1 - invLerp(3.45, 3.75, local) * 0.5;
    bline.style.transform = `scaleY(${(breathP * shrink).toFixed(3)})`;
  }

  // SCENE 7: 30.000s - 37.500s (Bar 17-20) — CLIMAX DROP: sheetSrc Magnetic Beat Snap
  function renderScene7(t, a) {
    const local = t - 30.0; // 0..7.5
    const dropSp = spring(local, 280, 17);
    const exit = easeInCubic(invLerp(7.15, 7.5, local));

    // Beat punch zoom on heavy 128 BPM kicks
    const kickZoom = 1 + a.drums * 0.016;
    const hdr = document.getElementById('s7-top-header');
    hdr.style.opacity = (clamp(invLerp(0, 0.25, local)) * (1 - exit)).toFixed(3);
    hdr.style.transform = `translateY(${lerp(-24, 0, dropSp).toFixed(1)}px)`;

    const chip = document.getElementById('s7-code-chip');
    chip.style.transform = `scale(${(lerp(0.8, 1, dropSp) + a.drums * 0.04).toFixed(3)})`;

    const tlBox = document.getElementById('s7-timeline-box');
    tlBox.style.opacity = (clamp(invLerp(0.05, 0.3, local)) * (1 - exit)).toFixed(3);
    tlBox.style.transform = `scale(${(lerp(0.92, 1, dropSp) * kickZoom).toFixed(4)})`;

    // Render Hero Magnetic Beat Snap Timeline Canvas
    const c = document.getElementById('s7-tl-canvas');
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 1720, 340);

    // 16 beats across the canvas (Bar 17..20)
    const numBeats = 16;
    const padL = 96;
    const trackW = 1720 - padL - 28;
    const beatW = trackW / numBeats;

    // Blue Beat Snap Grid cascading from left to right on Drop!
    const gridReveal = easeOutExpo(invLerp(0.0, 0.9, local)) * numBeats;
    for (let b = 0; b <= numBeats; b++) {
      if (b > gridReveal) break;
      const x = padL + b * beatW;
      const isBar = b % 4 === 0;
      ctx.strokeStyle = isBar ? 'rgba(56,189,248,0.85)' : 'rgba(59,130,246,0.38)';
      ctx.lineWidth = isBar ? 2.5 : 1.2;
      ctx.setLineDash(isBar ? [] : [5, 5]);
      ctx.beginPath();
      ctx.moveTo(x, 26); ctx.lineTo(x, 336);
      ctx.stroke();
      ctx.setLineDash([]);

      // Blue diamond beat tick at top ruler
      ctx.fillStyle = isBar ? '#38BDF8' : '#3B82F6';
      ctx.beginPath();
      ctx.moveTo(x, 8); ctx.lineTo(x + 5, 14); ctx.lineTo(x, 20); ctx.lineTo(x - 5, 14);
      ctx.closePath();
      ctx.fill();

      if (isBar && b < numBeats) {
        ctx.fillStyle = '#7DD3FC';
        ctx.font = '700 13px "Cascadia Code", monospace';
        ctx.fillText(`BAR ${17 + b / 4}.1`, x + 10, 19);
      }
    }

    // Track Labels
    const trackMeta = [
      { label: 'VIDEO', y: 42, h: 74, col: '#3B82F6' },
      { label: 'TEXT',  y: 132, h: 62, col: '#10B981' },
      { label: 'AUDIO', y: 210, h: 110, col: '#EF4444' },
    ];
    trackMeta.forEach((tr) => {
      ctx.fillStyle = tr.col;
      ctx.font = '800 13px "Cascadia Code", monospace';
      ctx.fillText(tr.label, 18, tr.y + tr.h / 2 + 5);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, tr.y + tr.h + 8); ctx.lineTo(1700, tr.y + tr.h + 8);
      ctx.stroke();
    });

    // Video clips that magnetically SNAP onto exact blue beat ticks on beats 0, 4, 8, 12!
    const vClips = [
      { b0: 0, bLen: 4, offsetPx: 54, snapAt: 0.45, name: 'S07_DROP_INTRO.mp4', grad: ['#1D4ED8', '#2563EB'] },
      { b0: 4, bLen: 4, offsetPx: -62, snapAt: 1.15, name: 'S07_BEAT_SYNC.mp4', grad: ['#2563EB', '#0EA5E9'] },
      { b0: 8, bLen: 4, offsetPx: 48, snapAt: 1.85, name: 'S07_BENTO_HIT.mp4', grad: ['#0284C7', '#3B82F6'] },
      { b0: 12, bLen: 4, offsetPx: -56, snapAt: 2.55, name: 'S07_FINALE_LOCK.mp4', grad: ['#4F46E5', '#2563EB'] },
    ];
    vClips.forEach((cl) => {
      const sp = spring(local - cl.snapAt, 320, 17);
      const dx = lerp(cl.offsetPx, 0, clamp(sp, 0, 1.12));
      const x = padL + cl.b0 * beatW + dx + 3;
      const w = cl.bLen * beatW - 6;
      const snapped = local >= cl.snapAt + 0.06;
      const flash = clamp(1 - (local - cl.snapAt) / 0.45) * (local >= cl.snapAt ? 1 : 0);

      const cg = ctx.createLinearGradient(x, 42, x + w, 116);
      cg.addColorStop(0, cl.grad[0]);
      cg.addColorStop(1, cl.grad[1]);
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.roundRect(x, 44, w, 70, 10);
      ctx.fill();

      ctx.strokeStyle = flash > 0.05 ? '#FFFFFF' : snapped ? '#7DD3FC' : 'rgba(255,255,255,0.22)';
      ctx.lineWidth = flash > 0.05 ? 3 : 1.5;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 15px "Cascadia Code", monospace';
      ctx.fillText(cl.name, x + 14, 74);
      ctx.fillStyle = snapped ? '#BAE6FD' : '#94A3B8';
      ctx.font = '600 12px "Cascadia Code", monospace';
      ctx.fillText(snapped ? 'SNAP ✓  ±0 FRAME' : 'ALIGNING...', x + 14, 98);

      // Electric cyan spark on magnetic snap moment
      if (flash > 0.05) {
        const sx = padL + cl.b0 * beatW;
        ctx.save();
        ctx.strokeStyle = `rgba(56,189,248,${flash})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx, 26); ctx.lineTo(sx, 336);
        ctx.stroke();
        ctx.restore();
      }
    });

    // Text Track Clips snapping in sync
    const tClips = [
      { b0: 1, bLen: 3, snapAt: 0.75, text: '一行 sheetSrc 零膨胀关联' },
      { b0: 5, bLen: 3, snapAt: 1.50, text: '蓝色拍点磁吸对齐' },
      { b0: 9, bLen: 3, snapAt: 2.25, text: '代码即画面 · 节拍即剪辑' },
      { b0: 13, bLen: 3, snapAt: 2.95, text: 'MP4 / CapCut 一键导出' },
    ];
    tClips.forEach((tc) => {
      const sp = spring(local - tc.snapAt, 280, 18);
      const op = clamp(invLerp(tc.snapAt - 0.1, tc.snapAt + 0.15, local));
      const x = padL + tc.b0 * beatW + 3;
      const w = tc.bLen * beatW - 6;
      ctx.save();
      ctx.globalAlpha = op;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.28)';
      ctx.strokeStyle = '#34D399';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(x, 134 + lerp(14, 0, sp), w, 56, 10);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ECFDF5';
      ctx.font = '700 16px "Noto Sans SC", sans-serif';
      ctx.fillText(tc.text, x + 14, 168 + lerp(14, 0, sp));
      ctx.restore();
    });

    // Audio Track Real High-Energy Drop Spectrum (frames 1800..2250)
    const playX = padL + (local / 7.5) * trackW;
    const barsN = 140;
    for (let i = 0; i < barsN; i++) {
      const fIdx = Math.floor(lerp(1800, 2249, i / barsN));
      const v = (ENV && ENV.master[fIdx]) ? ENV.master[fIdx] : 0.7;
      const bx = padL + (i / barsN) * trackW;
      const h = Math.max(8, v * 92);
      const passed = bx <= playX;
      ctx.fillStyle = passed ? '#FB7185' : 'rgba(248,113,113,0.28)';
      ctx.fillRect(bx, 265 - h / 2, 7, h);
    }

    // Glowing Red Playhead sweeping cleanly across Drop
    ctx.save();
    ctx.shadowColor = '#EF4444';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#EF4444';
    ctx.fillRect(playX - 2, 0, 4, 340);
    ctx.restore();

    // Bottom 4 Bento Power Cards punch in on Bar 19.1, 19.2, 19.3, 19.4 (local = 3.75 + i*0.46875)
    const bCards = document.querySelectorAll('.s7-bcard');
    bCards.forEach((card, i) => {
      const startAt = 3.55 + i * 0.34;
      const sp = spring(local - startAt, 260, 17);
      const op = clamp(invLerp(startAt - 0.05, startAt + 0.18, local)) * (1 - exit);
      const beatBump = local > startAt + 0.3 ? a.drums * 0.025 : 0;
      card.style.opacity = op.toFixed(3);
      card.style.transform = `translateY(${lerp(56, 0, sp).toFixed(1)}px) scale(${(lerp(0.88, 1, clamp(sp)) + beatBump).toFixed(4)})`;
    });
  }

  // SCENE 8: 37.500s - 43.000s (Bar 21-22 + 1.75s Tail) — Grand Brand Outro
  function renderScene8(t, a) {
    const local = t - 37.5; // 0..5.5
    const spIcon = spring(local, 170, 17);
    const spBrand = easeOutExpo(invLerp(0.18, 0.9, local));
    const spSlogan = easeOutExpo(invLerp(0.55, 1.35, local));
    // Bar 22.1 is at local = 1.875s! Light up dogfooding badge right on the crisp final hit!
    const spBadge = spring(local - 1.875, 220, 18);

    const icons = document.getElementById('s8-icons');
    icons.style.opacity = clamp(invLerp(0, 0.35, local)).toFixed(3);
    icons.style.transform = `scale(${lerp(0.75, 1.0, spIcon).toFixed(4)}) translateY(${lerp(24, 0, spIcon).toFixed(1)}px)`;

    // Live breathing icons
    const starScale = 1 + a.master * 0.22;
    document.getElementById('s8-icon-cut').innerHTML = jsonCutIconSVG('s8', Math.sin(local * 1.6) * 8, starScale);
    const tailAmp = clamp(a.master * 1.2, 0.15, 1.0);
    const barH = [
      38 + tailAmp * 26,
      68 + tailAmp * 42,
      102 + tailAmp * 38,
      68 + tailAmp * 42,
      38 + tailAmp * 26,
    ];
    document.getElementById('s8-icon-sound').innerHTML = jsonSoundIconSVG('s8', barH, starScale);

    const brand = document.getElementById('s8-brand');
    brand.style.opacity = spBrand.toFixed(3);
    brand.style.transform = `translateY(${lerp(26, 0, spBrand).toFixed(1)}px)`;

    const slogan = document.getElementById('s8-slogan');
    slogan.style.opacity = spSlogan.toFixed(3);
    slogan.style.transform = `translateY(${lerp(20, 0, spSlogan).toFixed(1)}px)`;

    const badge = document.getElementById('s8-dogfood');
    badge.style.opacity = clamp(invLerp(1.85, 2.25, local)).toFixed(3);
    badge.style.transform = `translateY(${lerp(24, 0, spBadge).toFixed(1)}px) scale(${lerp(0.92, 1, clamp(spBadge)).toFixed(3)})`;

    // Subtle graceful fade-to-obsidian on very last 0.45s
    const endFade = 1 - easeInCubic(invLerp(5.05, 5.5, local));
    document.getElementById('s8-center').style.opacity = endFade.toFixed(3);
  }

  // Master Scene Router
  const SCENE_META = [
    { id: 1, start: 0.0,   end: 3.75,  label: '01 / PROLOGUE' },
    { id: 2, start: 3.75,  end: 7.50,  label: '02 / THE JSON TWINS' },
    { id: 3, start: 7.50,  end: 15.00, label: '03 / JSONCUT · 100ms HOT RELOAD' },
    { id: 4, start: 15.00, end: 18.75, label: '04 / JSONCUT · PIN ANNOTATIONS' },
    { id: 5, start: 18.75, end: 26.25, label: '05 / JSONSOUND · AI LISTENING' },
    { id: 6, start: 26.25, end: 30.00, label: '06 / JSONSOUND · LAYERED SCORE' },
    { id: 7, start: 30.00, end: 37.50, label: '07 / SYNERGY · MAGNETIC BEAT SNAP' },
    { id: 8, start: 37.50, end: 43.05, label: '08 / FINALE' },
  ];

  let currentActiveScene = -1;

  function renderFrame(frame) {
    const t = frame / FPS;
    const a = getAudio(frame);

    let sc = SCENE_META[SCENE_META.length - 1];
    for (let i = 0; i < SCENE_META.length; i++) {
      if (t >= SCENE_META[i].start && t < SCENE_META[i].end) {
        sc = SCENE_META[i];
        break;
      }
    }

    if (currentActiveScene !== sc.id) {
      for (let i = 1; i <= 8; i++) {
        const el = document.getElementById(`scene-${i}`);
        if (el) el.classList.toggle('active', i === sc.id);
      }
      currentActiveScene = sc.id;
    }

    // Update top HUD (hidden during pure cinema S01 & S08)
    const hud = document.getElementById('hud-bar');
    const hudOp = (sc.id >= 2 && sc.id <= 7)
      ? (sc.id === 6 && t >= 29.48 ? 0 : 1)
      : 0;
    hud.style.opacity = String(hudOp);
    document.getElementById('hud-scene-label').textContent = sc.label;
    const barNum = Math.min(22, Math.floor(t / BAR_SEC) + 1);
    const beatNum = Math.floor((t % BAR_SEC) / BEAT_SEC) + 1;
    document.getElementById('hud-bar-label').textContent = `BAR ${String(barNum).padStart(2, '0')}.${beatNum}`;
    const dot = document.getElementById('hud-dot-l');
    dot.className = (sc.id === 4 || sc.id === 5) ? 'hud-dot red' : 'hud-dot';

    // Render global obsidian canvas + audio shockwaves
    renderBgAndFx(frame, t, sc.id, a);

    // Render active scene
    switch (sc.id) {
      case 1: renderScene1(t, a); break;
      case 2: renderScene2(t, a); break;
      case 3: renderScene3(t, a); break;
      case 4: renderScene4(t, a); break;
      case 5: renderScene5(t, a); break;
      case 6: renderScene6(t, a); break;
      case 7: renderScene7(t, a); break;
      case 8: renderScene8(t, a); break;
    }
  }

  initDOM();

  window.setAudioEnv = (data) => { ENV = data; };
  window.renderFrame = renderFrame;
})();
