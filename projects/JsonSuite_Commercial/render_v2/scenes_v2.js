/* JsonCut × JsonSound — White Studio Real-Capture 60fps Commercial Motion Engine */
(() => {
  'use strict';

  const FPS = 60;
  const BPM = 128;
  const BEAT = 60 / BPM;     // 0.46875s
  const BAR = BEAT * 4;      // 1.875s

  let ENV = null;

  const canvas = document.getElementById('master-canvas');
  const ctx = canvas.getContext('2d');

  // Preloaded 2160x1350 Retina Real Captures
  const IMG = {
    jcBase:   document.getElementById('img-jc-base'),
    jcHot:    document.getElementById('img-jc-hot'),
    jcPin:    document.getElementById('img-jc-pin'),
    jcRes:    document.getElementById('img-jc-res'),
    jcSnap:   document.getElementById('img-jc-snap'),
    jsListen: document.getElementById('img-js-listen'),
    jsLSolo:  document.getElementById('img-js-lsolo'),
    jsArr:    document.getElementById('img-js-arr'),
    jsASolo:  document.getElementById('img-js-asolo'),
    jsADrop:  document.getElementById('img-js-adrop'),
  };

  // Math & Physics Motion Curves
  const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const invLerp = (a, b, v) => clamp((v - a) / (b - a));
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
  const easeInCubic = (t) => Math.pow(clamp(t), 3);
  const easeOutExpo = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
  const easeInOutExpo = (t) => {
    t = clamp(t);
    if (t === 0 || t === 1) return t;
    return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
  };
  const easeInOutQuart = (t) => {
    t = clamp(t);
    return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
  };
  function spring(elapsed, stiffness = 280, damping = 18) {
    if (elapsed <= 0) return 0;
    const w0 = Math.sqrt(stiffness);
    const zeta = damping / (2 * w0);
    if (zeta < 1) {
      const wd = w0 * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * w0 * elapsed) * (Math.cos(wd * elapsed) + (zeta * w0 / wd) * Math.sin(wd * elapsed));
    }
    return 1 - Math.exp(-w0 * elapsed) * (1 + w0 * elapsed);
  }

  function getAudio(frame) {
    if (!ENV) {
      const t = frame / FPS;
      const p = Math.exp(-((t % BEAT) / BEAT) * 6);
      return { master: p * 0.6, drums: p, bass: p * 0.7, piano: 0.4, strings: 0.3, bands: new Array(24).fill(0.35) };
    }
    const i = clamp(Math.floor(frame), 0, ENV.totalFrames - 1);
    return {
      master: ENV.master[i] || 0,
      drums: (ENV.stems.drums && ENV.stems.drums[i]) || 0,
      bass: (ENV.stems.bass && ENV.stems.bass[i]) || 0,
      piano: (ENV.stems.piano && ENV.stems.piano[i]) || 0,
      strings: (ENV.stems.strings && ENV.stems.strings[i]) || 0,
      bands: ENV.bands[i] || new Array(24).fill(0),
    };
  }

  // ==================== WHITE STUDIO BACKGROUND ====================
  function drawWhiteStudioBg(t, a, bgWord = '', wordProgress = 0, tint = 'neutral') {
    const g = ctx.createLinearGradient(0, 0, 1920, 1080);
    if (tint === 'blue') {
      g.addColorStop(0, '#F8FAFC');
      g.addColorStop(0.5, '#FFFFFF');
      g.addColorStop(1, '#EFF6FF');
    } else if (tint === 'red') {
      g.addColorStop(0, '#FFFBFB');
      g.addColorStop(0.5, '#FFFFFF');
      g.addColorStop(1, '#FEF2F2');
    } else {
      g.addColorStop(0, '#F8FAFC');
      g.addColorStop(0.45, '#FFFFFF');
      g.addColorStop(1, '#F1F5F9');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1920, 1080);

    // Subtle audio-reactive pastel studio light wash
    const pulse = a.drums * 0.055;
    const g1 = ctx.createRadialGradient(420, 260, 20, 420, 260, 720 + a.drums * 180);
    g1.addColorStop(0, `rgba(37, 99, 235, ${0.065 + pulse})`);
    g1.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, 1920, 1080);

    const g2 = ctx.createRadialGradient(1520, 820, 20, 1520, 820, 680 + a.bass * 180);
    g2.addColorStop(0, `rgba(239, 68, 68, ${0.055 + a.bass * 0.045})`);
    g2.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, 1920, 1080);

    // Crisp Swiss architectural micro-grid
    ctx.save();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.042)';
    ctx.lineWidth = 1;
    const step = 64;
    const ox = (t * 18) % step;
    const oy = (t * 9) % step;
    ctx.beginPath();
    for (let x = -step + ox; x < 1920 + step; x += step) {
      ctx.moveTo(x, 0); ctx.lineTo(x, 1080);
    }
    for (let y = -step + oy; y < 1080 + step; y += step) {
      ctx.moveTo(0, y); ctx.lineTo(1920, y);
    }
    ctx.stroke();
    ctx.restore();

    // Giant kinetic parallax Swiss watermark typography in background
    if (bgWord) {
      ctx.save();
      ctx.font = '900 310px "Cascadia Code", "Noto Sans SC", sans-serif';
      ctx.fillStyle = 'rgba(15, 23, 42, 0.032)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const px = lerp(1120, 800, wordProgress);
      ctx.fillText(bgWord, px, 560);
      ctx.restore();
    }
  }

  // ==================== OFFICIAL WHITE CERAMIC BRAND ICONS ====================
  function drawBrace(cx, cy, h, left, strokeColor, lw) {
    const dir = left ? 1 : -1;
    const xEnd = cx + dir * h * 0.14;
    const xMid = cx - dir * h * 0.08;
    const xTip = cx - dir * h * 0.24;
    const y0 = cy - h / 2, y1 = cy + h / 2;
    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(xEnd, y0);
    ctx.bezierCurveTo(xMid, y0, xMid, y0 + h * 0.08, xMid, y0 + h * 0.22);
    ctx.lineTo(xMid, cy - h * 0.15);
    ctx.bezierCurveTo(xMid, cy - h * 0.04, xMid - dir * h * 0.04, cy - h * 0.01, xTip, cy);
    ctx.bezierCurveTo(xMid - dir * h * 0.04, cy + h * 0.01, xMid, cy + h * 0.04, xMid, cy + h * 0.15);
    ctx.lineTo(xMid, y1 - h * 0.22);
    ctx.bezierCurveTo(xMid, y1 - h * 0.08, xMid, y1, xEnd, y1);
    ctx.stroke();
    ctx.restore();
  }

  function drawFourStar(cx, cy, rOut, rIn, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, cy - rOut);
    ctx.lineTo(cx + rIn, cy - rIn);
    ctx.lineTo(cx + rOut, cy);
    ctx.lineTo(cx + rIn, cy + rIn);
    ctx.lineTo(cx, cy + rOut);
    ctx.lineTo(cx - rIn, cy + rIn);
    ctx.lineTo(cx - rOut, cy);
    ctx.lineTo(cx - rIn, cy - rIn);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawOfficialJsonCutIcon(cx, cy, size, playShift = 0, starScale = 1) {
    const r = size * 0.22;
    const x0 = cx - size / 2, y0 = cy - size / 2;
    ctx.save();
    // Studio soft shadow
    ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
    ctx.shadowBlur = size * 0.22;
    ctx.shadowOffsetY = size * 0.08;
    const bg = ctx.createLinearGradient(x0, y0, x0, y0 + size);
    bg.addColorStop(0, '#FFFFFF');
    bg.addColorStop(1, '#F1F5F9');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x0, y0, size, size, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = Math.max(2, size * 0.012);
    ctx.stroke();

    // Braces { }
    drawBrace(cx - size * 0.30, cy, size * 0.52, true, '#182230', size * 0.040);
    drawBrace(cx + size * 0.30, cy, size * 0.52, false, '#182230', size * 0.040);

    // Split timeline clips
    const px = cx + playShift * size * 0.08;
    const cL = cx - size * 0.21;
    const cR = cx + size * 0.21;
    const gap = size * 0.028;
    const ch = size * 0.15;
    const cr = size * 0.04;
    const rows = [
      { y: cy - size * 0.18, col: '#CBD5E1' },
      { y: cy + size * 0.03, col: '#94A3B8' },
    ];
    rows.forEach((row) => {
      ctx.fillStyle = row.col;
      ctx.beginPath(); ctx.roundRect(cL, row.y, Math.max(8, px - gap - cL), ch, cr); ctx.fill();
      ctx.beginPath(); ctx.roundRect(px + gap, row.y, Math.max(8, cR - (px + gap)), ch, cr); ctx.fill();
    });

    // Iconic Coral Red Playhead
    ctx.fillStyle = '#EF3E36';
    ctx.shadowColor = 'rgba(239, 62, 54, 0.35)';
    ctx.shadowBlur = size * 0.06;
    ctx.beginPath();
    ctx.roundRect(px - size * 0.015, cy - size * 0.29, size * 0.030, size * 0.58, size * 0.015);
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // Iconic AI Blue Star
    drawFourStar(cx + size * 0.12, cy - size * 0.23, size * 0.056 * starScale, size * 0.018 * starScale, '#2563EB');
    ctx.restore();
  }

  function drawOfficialJsonSoundIcon(cx, cy, size, barFracs = [0.36, 0.66, 1.0, 0.66, 0.36], starScale = 1) {
    const r = size * 0.22;
    const x0 = cx - size / 2, y0 = cy - size / 2;
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
    ctx.shadowBlur = size * 0.22;
    ctx.shadowOffsetY = size * 0.08;
    const bg = ctx.createLinearGradient(x0, y0, x0, y0 + size);
    bg.addColorStop(0, '#FFFFFF');
    bg.addColorStop(1, '#F1F5F9');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x0, y0, size, size, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = Math.max(2, size * 0.012);
    ctx.stroke();

    drawBrace(cx - size * 0.30, cy, size * 0.52, true, '#182230', size * 0.040);
    drawBrace(cx + size * 0.30, cy, size * 0.52, false, '#182230', size * 0.040);

    const offsets = [-0.19, -0.095, 0, 0.095, 0.19];
    const cols = ['#CBD5E1', '#94A3B8', '#EF3E36', '#94A3B8', '#CBD5E1'];
    const bw = size * 0.052;
    const maxH = size * 0.49;
    offsets.forEach((ox, i) => {
      const h = Math.max(bw, clamp(barFracs[i], 0.18, 1.05) * maxH);
      ctx.fillStyle = cols[i];
      if (i === 2) {
        ctx.shadowColor = 'rgba(239, 62, 54, 0.35)';
        ctx.shadowBlur = size * 0.06;
      } else {
        ctx.shadowColor = 'transparent';
      }
      ctx.beginPath();
      ctx.roundRect(cx + ox * size - bw / 2, cy - h / 2, bw, h, bw / 2);
      ctx.fill();
    });
    ctx.shadowColor = 'transparent';
    drawFourStar(cx + size * 0.14, cy - size * 0.23, size * 0.056 * starScale, size * 0.018 * starScale, '#2563EB');
    ctx.restore();
  }

  // ==================== REAL SCREEN 3D CAMERA RIG RENDERER ====================
  // Renders a 2160x1350 authentic product screenshot inside a studio device frame
  // with macro zoom (focusX, focusY in normalized 0..1 image coords), subtle tilt,
  // layered studio shadows, directional whip-blur, specular glass reflection & optional loupe!
  function drawRealScreenStage(img, opts) {
    if (!img || !img.complete || img.naturalWidth === 0) return;
    const {
      x = 960,          // center X on 1920x1080 canvas
      y = 568,          // center Y on 1920x1080 canvas
      w = 1480,         // frame width on canvas
      h = 925,          // frame height (16:10 matches 1440x900)
      zoom = 1.0,       // macro zoom inside the screen (>=1.0)
      focusX = 0.5,     // normalized focal X inside screenshot (0..1)
      focusY = 0.5,     // normalized focal Y inside screenshot (0..1)
      scale = 1.0,      // outer card scale
      rotDeg = 0,       // slight dynamic dutch tilt / 3D swing
      skewY = 0,        // subtle pseudo-3D perspective skew
      blurPx = 0,       // whip-pan motion blur!
      glint = 0.3,      // specular glass sweep 0..1
      alpha = 1.0,
      crossImg = null,  // optional second real capture for crisp hot-reload crossfade/wipe
      crossT = 0,       // 0..1 transition to crossImg
      crossMode = 'fade', // 'fade' or 'scan'
      highlightRect = null, // { nx, ny, nw, nh, color, label } normalized inside screen
    } = opts;

    ctx.save();
    ctx.globalAlpha = clamp(alpha);
    ctx.translate(x, y);
    if (rotDeg) ctx.rotate((rotDeg * Math.PI) / 180);
    if (skewY) ctx.transform(1, skewY, 0, 1, 0, 0);
    ctx.scale(scale, scale);

    if (blurPx > 0.3) {
      ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
    }

    const rx = -w / 2, ry = -h / 2, rad = 20;

    // 1. Multi-layer Apple Studio Soft Shadow
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
    ctx.shadowBlur = 72;
    ctx.shadowOffsetY = 34;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.roundRect(rx, ry, w, h, rad);
    ctx.fill();
    ctx.restore();

    // 2. Clipped High-Resolution Real Product Screen with Macro Camera Pan/Zoom
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(rx, ry, w, h, rad);
    ctx.clip();

    const drawCropped = (imageEl) => {
      const iw = imageEl.naturalWidth;
      const ih = imageEl.naturalHeight;
      const sw = iw / zoom;
      const sh = ih / zoom;
      const sx = clamp(focusX * iw - sw / 2, 0, iw - sw);
      const sy = clamp(focusY * ih - sh / 2, 0, ih - sh);
      ctx.drawImage(imageEl, sx, sy, sw, sh, rx, ry, w, h);
      return { sx, sy, sw, sh, iw, ih };
    };

    const view = drawCropped(img);

    if (crossImg && crossImg.complete && crossT > 0) {
      if (crossMode === 'scan') {
        const splitX = rx + w * clamp(crossT);
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx, ry, w * clamp(crossT), h);
        ctx.clip();
        drawCropped(crossImg);
        ctx.restore();
        // Electric blue AI scanline bar right on the wipe edge
        if (crossT > 0.01 && crossT < 0.99) {
          const sg = ctx.createLinearGradient(splitX - 90, 0, splitX + 12, 0);
          sg.addColorStop(0, 'rgba(37,99,235,0)');
          sg.addColorStop(0.85, 'rgba(37,99,235,0.28)');
          sg.addColorStop(1, 'rgba(59,130,246,0.95)');
          ctx.fillStyle = sg;
          ctx.fillRect(splitX - 90, ry, 102, h);
        }
      } else {
        ctx.save();
        ctx.globalAlpha = clamp(crossT);
        drawCropped(crossImg);
        ctx.restore();
      }
    }

    // Optional Precision Spotlight Highlight Callout mapped accurately to zoomed image coordinates!
    if (highlightRect && highlightRect.alpha > 0.02) {
      const { nx, ny, nw, nh, color = '#2563EB', label = '', alpha: ha } = highlightRect;
      const px = rx + ((nx * view.iw - view.sx) / view.sw) * w;
      const py = ry + ((ny * view.ih - view.sy) / view.sh) * h;
      const pw = (nw * view.iw / view.sw) * w;
      const ph = (nh * view.ih / view.sh) * h;
      ctx.save();
      ctx.globalAlpha = clamp(ha);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.5;
      ctx.shadowColor = color;
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 12);
      ctx.stroke();
      ctx.shadowBlur = 0;
      if (label) {
        ctx.fillStyle = color;
        ctx.font = '800 14px "Cascadia Code", "Noto Sans SC", sans-serif';
        const tw = ctx.measureText(label).width + 22;
        const lx = clamp(px, rx + 20, rx + w - tw - 20);
        const ly = clamp(py - 32, ry + 14, ry + h - 34);
        ctx.beginPath();
        ctx.roundRect(lx, ly, tw, 26, 8);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(label, lx + 11, ly + 18);
      }
      ctx.restore();
    }

    // 3. Specular Glass Reflection Sweep
    const gx = rx + lerp(-w * 0.4, w * 1.4, glint);
    const gg = ctx.createLinearGradient(gx - 220, ry, gx + 220, ry + h);
    gg.addColorStop(0, 'rgba(255,255,255,0)');
    gg.addColorStop(0.5, 'rgba(255,255,255,0.16)');
    gg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gg;
    ctx.fillRect(rx, ry, w, h);

    ctx.restore(); // end clip

    // 4. Precision Hardware Frame Rim
    ctx.filter = 'none';
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(rx, ry, w, h, rad);
    ctx.stroke();

    ctx.restore();
  }

  // Animated Studio Pointer + Click Ripple
  function drawCursorAndRipple(x, y, clickDt = -1, alpha = 1) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = clamp(alpha);
    if (clickDt >= 0 && clickDt < 0.65) {
      const p = clickDt / 0.65;
      ctx.strokeStyle = `rgba(37, 99, 235, ${(1 - p) * 0.85})`;
      ctx.lineWidth = lerp(4, 1, p);
      ctx.beginPath();
      ctx.arc(x, y, lerp(10, 74, easeOutExpo(p)), 0, Math.PI * 2);
      ctx.stroke();
    }
    const squish = clickDt >= 0 && clickDt < 0.14 ? 0.82 : 1.0;
    ctx.translate(x, y);
    ctx.scale(squish, squish);
    ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#0F172A';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 32);
    ctx.lineTo(9, 24);
    ctx.lineTo(17, 36);
    ctx.lineTo(22, 33);
    ctx.lineTo(14, 21);
    ctx.lineTo(25, 20);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Kinetic Masked Text Line Reveal (Apple Keynote typography!)
  function drawMaskedText(text, x, y, progress, opts = {}) {
    const {
      font = '900 88px "Noto Sans SC", sans-serif',
      color = '#0F172A',
      align = 'center',
      slideY = 84,
    } = opts;
    ctx.save();
    ctx.font = font;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    const hClip = 140;
    ctx.beginPath();
    ctx.rect(0, y - hClip / 2, 1920, hClip);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.globalAlpha = clamp(progress * 1.4);
    ctx.fillText(text, x, y + lerp(slideY, 0, easeOutExpo(progress)));
    ctx.restore();
  }

  // Hide all DOM overlays cleanly before each frame
  function hideOverlays() {
    document.getElementById('editorial-head').style.opacity = '0';
    document.getElementById('s3-code-float').style.opacity = '0';
    document.getElementById('s4-callout').style.opacity = '0';
    document.getElementById('s5-callout').style.opacity = '0';
    document.getElementById('s6-callout').style.opacity = '0';
  }

  function showEditorial(kicker, title, barText, dotClass, enterP) {
    const el = document.getElementById('editorial-head');
    el.style.opacity = clamp(enterP).toFixed(3);
    el.style.transform = `translateY(${lerp(-18, 0, easeOutExpo(enterP)).toFixed(1)}px)`;
    document.getElementById('ed-kicker').textContent = kicker;
    document.getElementById('ed-title').textContent = title;
    document.getElementById('ed-bar').textContent = barText;
    document.getElementById('ed-dot').className = dotClass;
  }

  // ==================== 8 SCENES (30.00s = 1800 FRAMES @ 60FPS) ====================

  // S01: 0.000s - 1.875s (Bar 1, 112.5 -> 112 frames) — Pure White Kinetic Hook
  function renderS01(t, a) {
    const local = t; // 0..1.875
    drawWhiteStudioBg(t, a, '{ JSON }', local / 1.875, 'blue');

    const sp = spring(local, 320, 17);
    const outKick = easeInCubic(invLerp(1.55, 1.875, local));
    const spread = lerp(60, 560, clamp(sp, 0, 1.15)) * lerp(1, 0.35, outKick);
    const braceH = lerp(180, 290, clamp(sp)) * (1 + a.drums * 0.06);

    // Kinetic speed lines radiating subtly on opening snap
    if (local < 0.55) {
      const lp = local / 0.55;
      ctx.save();
      ctx.strokeStyle = `rgba(37, 99, 235, ${(1 - lp) * 0.32})`;
      ctx.lineWidth = 2.5;
      for (let k = -2; k <= 2; k++) {
        const yy = 540 + k * 76;
        const dx = lerp(180, 740, easeOutExpo(lp));
        ctx.beginPath(); ctx.moveTo(960 - dx, yy); ctx.lineTo(960 - dx - 110 * (1 - lp), yy); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(960 + dx, yy); ctx.lineTo(960 + dx + 110 * (1 - lp), yy); ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = 1 - outKick * 0.35;
    drawBrace(960 - spread, 540, braceH, true, '#0F172A', 15);
    drawBrace(960 + spread, 540, braceH, false, '#0F172A', 15);

    // Top micro pill
    const pillP = easeOutExpo(invLerp(0.05, 0.45, local));
    ctx.save();
    ctx.globalAlpha = pillP * (1 - outKick);
    ctx.fillStyle = '#EFF6FF';
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.30)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(960 - 196, 360 + lerp(16, 0, pillP), 392, 38, 19);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#2563EB';
    ctx.font = '700 15px "Cascadia Code", monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('AI-NATIVE AUDIOVISUAL WORKFLOW', 960, 379 + lerp(16, 0, pillP));
    ctx.restore();

    // Masked Kinetic Headline
    drawMaskedText('当剪辑与配乐', 960, 488, invLerp(0.08, 0.58, local), {
      font: '900 94px "Noto Sans SC", sans-serif', color: '#0F172A', slideY: 96,
    });
    drawMaskedText('从此由 JSON 原生驱动', 960, 606, invLerp(0.22, 0.78, local), {
      font: '900 84px "Noto Sans SC", sans-serif', color: '#2563EB', slideY: 96,
    });
    ctx.restore();
  }

  // S02: 1.875s - 3.750s (Bar 2, 1.875s) — Punchy Twin Brand Reveal (ZERO drag!)
  function renderS02(t, a) {
    const local = t - 1.875; // 0..1.875
    drawWhiteStudioBg(t, a, 'TWINS', local / 1.875, 'neutral');

    const spL = spring(local, 300, 17);
    const spR = spring(local - 0.06, 300, 17);
    const kick = 1 + a.drums * 0.04;

    // Center Coral Red Laser Burst on Bar 2.1
    if (local < 0.45) {
      const p = local / 0.45;
      ctx.save();
      ctx.strokeStyle = `rgba(239, 68, 68, ${(1 - p) * 0.75})`;
      ctx.lineWidth = lerp(8, 1, p);
      ctx.beginPath();
      ctx.moveTo(960, 540 - lerp(40, 520, easeOutExpo(p)));
      ctx.lineTo(960, 540 + lerp(40, 520, easeOutExpo(p)));
      ctx.stroke();
      ctx.restore();
    }

    // Left: Official JsonCut Icon + Crisp Label
    const lx = lerp(820, 650, spL);
    const rx = lerp(1100, 1270, spR);
    drawOfficialJsonCutIcon(lx, 420, 230 * kick, Math.sin(local * 5.2) * 1.1, 1 + a.drums * 0.35);

    const b = a.bands;
    const fracs = [
      0.28 + (b[2] || 0.2) * 0.55,
      0.46 + (b[6] || 0.3) * 0.52,
      0.66 + a.drums * 0.38,
      0.46 + (b[12] || 0.3) * 0.52,
      0.28 + (b[18] || 0.2) * 0.55,
    ];
    drawOfficialJsonSoundIcon(rx, 420, 230 * kick, fracs, 1 + a.drums * 0.35);

    // Center "×" connector + animated energy pills
    ctx.save();
    ctx.fillStyle = '#94A3B8';
    ctx.font = '300 66px "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha = clamp(invLerp(0.15, 0.45, local));
    ctx.fillText('×', 960, 420);
    ctx.restore();

    // Brand Titles
    const tP = easeOutExpo(invLerp(0.10, 0.55, local));
    ctx.save();
    ctx.globalAlpha = tP;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 62px "Noto Sans SC", sans-serif';
    ctx.fillStyle = '#0F172A'; ctx.fillText('JsonCut', lx, 595 + lerp(28, 0, tP));
    ctx.fillStyle = '#0F172A'; ctx.fillText('JsonSound', rx, 595 + lerp(28, 0, tP));

    ctx.font = '600 22px "Noto Sans SC", sans-serif';
    ctx.fillStyle = '#2563EB'; ctx.fillText('声明式视频剪辑 · 100ms 热更新', lx, 646 + lerp(24, 0, tP));
    ctx.fillStyle = '#EF4444'; ctx.fillText('AI 听音拆层 · 分层 JSON 编曲', rx, 646 + lerp(24, 0, tP));
    ctx.restore();

    // Bottom punchy claim
    drawMaskedText('100% 真实产品实拍演示', 960, 815, invLerp(0.32, 0.85, local), {
      font: '800 34px "Noto Sans SC", sans-serif', color: '#475569', slideY: 48,
    });
  }

  // S03: 3.750s - 9.375s (Bar 3-5, 5.625s) — REAL JsonCut: 100ms Hot Reload + Macro Whip-Pan!
  function renderS03(t, a) {
    const local = t - 3.75; // 0..5.625
    drawWhiteStudioBg(t, a, '100MS', local / 5.625, 'blue');

    const barNum = 3 + Math.floor(local / BAR);
    const beatNum = 1 + Math.floor((local % BAR) / BEAT);
    showEditorial('01 / JSONCUT · LIVE HOT RELOAD', '改写 JSON，100ms 实时热更新预览', `BAR 0${barNum}.${beatNum}`, 'dot-blue', invLerp(0, 0.25, local));

    // Dynamic Camera Rig choreography:
    // 0.00 - 1.875s (Bar 3): Whip-Pan enter into crisp overview of real JsonCut
    // 1.875 - 3.750s (Bar 4): Code patch fires -> Hot reload triggers jcHot! Camera macro zooms 2.15x onto real toast & subtitle!
    // 3.750 - 5.625s (Bar 5): Whip-Pan down onto real timeline track showing newly added clip & beat ticks -> pull out!
    const whipIn = spring(local, 240, 19);
    const toMacro1 = easeInOutExpo(invLerp(1.95, 2.70, local));
    const toMacro2 = easeInOutExpo(invLerp(3.70, 4.35, local));
    const pullBack = easeInOutExpo(invLerp(4.95, 5.55, local));

    let zoom = 1.0, fx = 0.5, fy = 0.5, rot = 0, skew = 0, blur = 0;
    zoom = lerp(1.0, 2.18, toMacro1);
    fx = lerp(0.50, 0.55, toMacro1);
    fy = lerp(0.50, 0.26, toMacro1); // Locks onto real "已自动同步外部工程改动" toast & blue subtitle!

    if (toMacro2 > 0) {
      zoom = lerp(zoom, 2.05, toMacro2);
      fx = lerp(fx, 0.40, toMacro2);
      fy = lerp(fy, 0.87, toMacro2); // Locks onto real timeline clips + green beat ticks!
    }
    if (pullBack > 0) {
      zoom = lerp(zoom, 1.08, pullBack);
      fx = lerp(fx, 0.50, pullBack);
      fy = lerp(fy, 0.52, pullBack);
    }

    // Motion blur peak during fast whip movements!
    const vIn = local < 0.28 ? (1 - local / 0.28) * 9 : 0;
    const vM1 = Math.sin(clamp(invLerp(1.95, 2.70, local)) * Math.PI) * 5.5;
    const vM2 = Math.sin(clamp(invLerp(3.70, 4.35, local)) * Math.PI) * 7.5;
    blur = Math.max(vIn, vM1, vM2);

    const cx = lerp(1420, 995, whipIn);
    rot = lerp(4.5, -1.0, clamp(whipIn)) * (1 - toMacro1 * 0.7);
    skew = lerp(-0.04, 0.012, clamp(whipIn)) * (1 - toMacro1);

    const hotT = easeOutExpo(invLerp(1.88, 2.12, local));
    const showHlToast = toMacro1 * (1 - toMacro2);

    drawRealScreenStage(IMG.jcBase, {
      x: cx, y: 568, w: 1520, h: 950,
      zoom, focusX: fx, focusY: fy,
      scale: 0.94 + a.drums * 0.012,
      rotDeg: rot, skewY: skew, blurPx: blur,
      glint: (local * 0.28) % 1,
      crossImg: IMG.jcHot,
      crossT: hotT,
      crossMode: 'fade',
      highlightRect: showHlToast > 0.25 ? {
        nx: 0.542, ny: 0.068, nw: 0.232, nh: 0.175,
        color: '#2563EB', label: '100ms 实时同步摘要', alpha: showHlToast,
      } : (toMacro2 > 0.35 && pullBack < 0.5 ? {
        nx: 0.432, ny: 0.875, nw: 0.238, nh: 0.055,
        color: '#10B981', label: '+ 新增字幕片段', alpha: toMacro2 * (1 - pullBack),
      } : null),
    });

    // Floating dark JSON Patch Card (pops in Bar 3.3, pulses on Bar 4.1 save, retracts cleanly on Bar 5.1)
    const codeIn = spring(local - 0.85, 260, 19);
    const codeOut = easeInCubic(invLerp(3.45, 3.85, local));
    const codeEl = document.getElementById('s3-code-float');
    const codeOp = clamp(invLerp(0.82, 1.05, local)) * (1 - codeOut);
    codeEl.style.opacity = codeOp.toFixed(3);
    codeEl.style.transform = `translateY(${lerp(60, 0, codeIn).toFixed(1)}px) scale(${(lerp(0.9, 1, clamp(codeIn)) * (1 - codeOut * 0.1)).toFixed(3)})`;

    const patched = local >= 1.88;
    document.getElementById('s3-ms-tag').textContent = patched ? '✓ SYNCED · 84ms' : '● WRITING JSON...';
    document.getElementById('s3-code-lines').innerHTML = `
      <div><span class="tk-k">"id"</span><span class="tk-p">: </span><span class="tk-s">"t_01"</span><span class="tk-p">,</span></div>
      <div style="background:${patched ? 'rgba(59,130,246,0.22)' : 'transparent'};border-radius:6px;padding:0 6px;margin:0 -6px;"><span class="tk-k">"text"</span><span class="tk-p">: </span><span class="tk-s">"${patched ? '保存即渲染 · 所见即所得' : 'JSON 驱动 · 100ms 热更新'}"</span><span class="tk-p">,</span></div>
      <div style="background:${patched ? 'rgba(16,185,129,0.20)' : 'transparent'};border-radius:6px;padding:0 6px;margin:0 -6px;"><span class="tk-k">"append"</span><span class="tk-p">: </span><span class="tk-s">"卡点副标题 (3.75s)"</span></div>`;

    // Electric data arc firing from code card to real JsonCut window at Bar 4.1 (1.88s)
    const arcDt = local - 1.82;
    if (arcDt >= 0 && arcDt < 0.45) {
      const p = arcDt / 0.45;
      ctx.save();
      ctx.strokeStyle = `rgba(37, 99, 235, ${Math.sin(p * Math.PI) * 0.9})`;
      ctx.lineWidth = 4;
      ctx.setLineDash([12, 8]);
      ctx.beginPath();
      ctx.moveTo(590, 880);
      ctx.quadraticCurveTo(780, 620, 1080, 340);
      ctx.stroke();
      ctx.setLineDash([]);
      const u = easeOutExpo(p);
      const ox = (1 - u) * (1 - u) * 590 + 2 * (1 - u) * u * 780 + u * u * 1080;
      const oy = (1 - u) * (1 - u) * 880 + 2 * (1 - u) * u * 620 + u * u * 340;
      ctx.fillStyle = '#2563EB';
      ctx.shadowColor = '#3B82F6';
      ctx.shadowBlur = 20;
      ctx.beginPath(); ctx.arc(ox, oy, 11, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }

  // S04: 9.375s - 13.125s (Bar 6-7, 3.75s) — REAL JsonCut: Spatial Pin Annotation & AI Fix!
  function renderS04(t, a) {
    const local = t - 9.375; // 0..3.75
    drawWhiteStudioBg(t, a, 'ANNOTATE', local / 3.75, 'blue');

    const barNum = 6 + Math.floor(local / BAR);
    const beatNum = 1 + Math.floor((local % BAR) / BEAT);
    showEditorial('02 / JSONCUT · HUMAN-AI LOOP', '画布直点留批注，AI 自动修复与回滚', `BAR 0${barNum}.${beatNum}`, 'dot-red', invLerp(0, 0.22, local));

    // Choreography:
    // 0.00 - 1.875s (Bar 6): Macro focus onto real jcPin showing blue Pin #1 + right AI Notes panel!
    // 1.875s (Bar 7.1): Electric AI Scanline sweeps across real window -> transforms into jcRes ("当前待处理批注已全部解决"!)
    const spIn = spring(local, 260, 18);
    const scanT = easeInOutExpo(invLerp(1.82, 2.35, local));
    const zoomToRes = easeInOutExpo(invLerp(2.15, 2.95, local));

    const zoom = lerp(1.62, 1.88, zoomToRes);
    const fx = lerp(0.64, 0.72, zoomToRes);
    const fy = lerp(0.36, 0.25, zoomToRes);
    const blur = local < 0.22 ? (1 - local / 0.22) * 8 : Math.sin(clamp(invLerp(2.15, 2.95, local)) * Math.PI) * 4;

    drawRealScreenStage(IMG.jcPin, {
      x: lerp(560, 960, spIn), y: 568, w: 1520, h: 950,
      zoom, focusX: fx, focusY: fy,
      scale: 0.94 + a.drums * 0.012,
      rotDeg: lerp(-3.5, 0.8, clamp(spIn)),
      blurPx: blur,
      glint: (local * 0.32) % 1,
      crossImg: IMG.jcRes,
      crossT: scanT,
      crossMode: 'scan',
      highlightRect: zoomToRes > 0.35 ? {
        nx: 0.788, ny: 0.302, nw: 0.200, nh: 0.062,
        color: '#10B981', label: '✓ 批注闭环已解决', alpha: zoomToRes,
      } : {
        nx: 0.785, ny: 0.295, nw: 0.205, nh: 0.11,
        color: '#2563EB', label: '真实空间坐标批注', alpha: clamp(invLerp(0.3, 0.6, local)) * (1 - scanT),
      },
    });

    // Animated Cursor pointing to real Pin on canvas during first half
    if (local < 1.75) {
      const cm = easeOutExpo(invLerp(0.15, 0.65, local));
      drawCursorAndRipple(lerp(620, 740, cm), lerp(680, 560, cm), local - 0.68, 1 - invLerp(1.4, 1.75, local));
    }

    // Bottom-left Studio Callout
    const cEl = document.getElementById('s4-callout');
    const cSp = spring(local - 0.2, 260, 19);
    cEl.style.opacity = clamp(invLerp(0.15, 0.4, local)).toFixed(3);
    cEl.style.transform = `translateY(${lerp(42, 0, cSp).toFixed(1)}px)`;
    const done = local >= 2.25;
    const badge = document.getElementById('s4-badge');
    badge.textContent = done ? '✓ RESOLVED · 可一键撤销' : '● PIN #1 PENDING';
    badge.style.background = done ? '#ECFDF5' : '#EFF6FF';
    badge.style.color = done ? '#059669' : '#2563EB';
    document.getElementById('s4-sub').textContent = done
      ? 'annotations[0] · resolved: true · 字幕居中 + 字号 44px'
      : 'annotations[0] · (-120, 150) · "字幕居中对齐，字号放大"';
  }

  // S05: 13.125s - 18.750s (Bar 8-10, 5.625s) — REAL JsonSound 听音: Stems + Beats + Spectrogram!
  function renderS05(t, a) {
    const local = t - 13.125; // 0..5.625
    drawWhiteStudioBg(t, a, 'LISTEN', local / 5.625, 'red');

    const barNum = 8 + Math.floor(local / BAR);
    const beatNum = 1 + Math.floor((local % BAR) / BEAT);
    showEditorial('03 / JSONSOUND · 听音实拍', '真实多轨拆层与拍点检测，让 AI 听懂音乐', `BAR ${String(barNum).padStart(2, '0')}.${beatNum}`, 'dot-red', invLerp(0, 0.25, local));

    // Choreography:
    // Bar 8 (0..1.875s): Coral Red Playhead Match-Cut Wipe unveils real jsListen -> 1.85x glides across real 鼓/贝斯/其他/人声 stems!
    // Bar 9 (1.875..3.75s): Fast Whip-Pan DOWN onto real bottom Spectrogram + Red Downbeat Peaks + Black Bar 78 Grid (2.15x macro)!
    // Bar 10 (3.75..5.625s): Pull out smoothly to full real JsonSound 听音 UI while highlighting solo stem!
    const whipToBottom = easeInOutExpo(invLerp(1.85, 2.48, local));
    const pullToFull = easeInOutExpo(invLerp(3.75, 4.45, local));

    let zoom = lerp(1.52, 1.68, invLerp(0, 1.85, local));
    let fx = lerp(0.24, 0.48, invLerp(0, 1.85, local));
    let fy = 0.27; // Top half: real 鼓/贝斯/其他/人声 labels + separated stems!

    if (whipToBottom > 0) {
      zoom = lerp(zoom, 2.08, whipToBottom);
      fx = lerp(fx, 0.52, whipToBottom);
      fy = lerp(fy, 0.80, whipToBottom); // Bottom half: real spectrogram + red downbeat peaks + Bar 78!
    }
    if (pullToFull > 0) {
      zoom = lerp(zoom, 1.0, pullToFull);
      fx = lerp(fx, 0.50, pullToFull);
      fy = lerp(fy, 0.50, pullToFull);
    }

    const blur = Math.max(
      local < 0.22 ? (1 - local / 0.22) * 7 : 0,
      Math.sin(clamp(invLerp(1.85, 2.48, local)) * Math.PI) * 9.5,
      Math.sin(clamp(invLerp(3.75, 4.45, local)) * Math.PI) * 6.0
    );

    drawRealScreenStage(IMG.jsListen, {
      x: 960, y: 568, w: 1540, h: 962,
      zoom, focusX: fx, focusY: fy,
      scale: 0.94 + a.drums * 0.015,
      rotDeg: lerp(2.0, -1.2, local / 5.625) * (1 - pullToFull * 0.6),
      blurPx: blur,
      glint: (local * 0.30) % 1,
      highlightRect: whipToBottom > 0.4 && pullToFull < 0.5 ? {
        nx: 0.425, ny: 0.875, nw: 0.195, nh: 0.095,
        color: '#EF4444', label: '红峰重拍 · 精准小节网格', alpha: whipToBottom * (1 - pullToFull),
      } : null,
    });

    // Coral Red Match-Cut Playhead Laser Sweep on entry (0..0.32s)
    if (local < 0.32) {
      const wp = easeOutExpo(local / 0.32);
      const lx = lerp(120, 1840, wp);
      ctx.save();
      ctx.fillStyle = '#EF4444';
      ctx.shadowColor = 'rgba(239, 68, 68, 0.7)';
      ctx.shadowBlur = 24;
      ctx.fillRect(lx - 3, 0, 6, 1080);
      ctx.restore();
    }

    // Bottom-right Studio Callout
    const cEl = document.getElementById('s5-callout');
    const cSp = spring(local - 0.35, 240, 19);
    cEl.style.opacity = clamp(invLerp(0.3, 0.6, local)).toFixed(3);
    cEl.style.transform = `translateY(${lerp(42, 0, cSp).toFixed(1)}px)`;
  }

  // S06: 18.750s - 22.500s (Bar 11-12, 3.75s) — REAL JsonSound 编曲: Solo & Matrix + Bar 12.4 Breath!
  function renderS06(t, a) {
    const local = t - 18.75; // 0..3.75
    const isBreath = local >= 3.26; // Exact Bar 12.4 musical "停" breath pause (22.031s - 22.500s)!

    if (isBreath) {
      // Ultra-crisp White Studio Breath Pause before the massive Drop!
      const bp = easeOutExpo(invLerp(3.26, 3.42, local));
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, 1920, 1080);
      const lineH = lerp(240, 110, invLerp(3.42, 3.75, local));
      ctx.save();
      ctx.fillStyle = '#EF4444';
      ctx.shadowColor = 'rgba(239, 68, 68, 0.45)';
      ctx.shadowBlur = 22;
      ctx.beginPath();
      ctx.roundRect(960 - 2.5, 480 - lineH / 2, 5, lineH, 3);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#0F172A';
      ctx.font = '900 26px "Cascadia Code", monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.globalAlpha = bp;
      ctx.fillText('SYNC LOCKED  ·  DROP INCOMING', 960, 610);
      ctx.restore();
      return;
    }

    drawWhiteStudioBg(t, a, 'COMPOSE', local / 3.75, 'neutral');
    const barNum = 11 + Math.floor(local / BAR);
    const beatNum = 1 + Math.floor((local % BAR) / BEAT);
    showEditorial('04 / JSONSOUND · 编曲实拍', '本片配乐真实工程：5 步分层编曲与单听', `BAR ${barNum}.${beatNum}`, 'dot-green', invLerp(0, 0.22, local));

    // Choreography:
    // 0.00 - 1.35s: Full real 编曲 UI sweeps in -> cursor zips to real "S" solo buttons on left
    // 1.40s: Click! Real UI switches to jsASolo (鼓 + 橡皮低音 orange S solo active, other 8 tracks dimmed!) + Macro zoom 1.85x!
    // 2.35 - 3.26s: Fast pan across piano-roll grid towards Drop bar 13!
    const spIn = spring(local, 250, 18);
    const soloT = easeOutExpo(invLerp(1.38, 1.56, local));
    const panRight = easeInOutExpo(invLerp(2.15, 3.22, local));
    const zoom = lerp(1.08, 1.82, easeInOutExpo(invLerp(1.15, 1.75, local)));
    const fx = lerp(0.50, 0.24, easeInOutExpo(invLerp(1.15, 1.75, local))) + panRight * 0.48;
    const fy = lerp(0.50, 0.42, easeInOutExpo(invLerp(1.15, 1.75, local)));
    const blur = Math.max(
      local < 0.20 ? (1 - local / 0.20) * 8 : 0,
      Math.sin(clamp(invLerp(2.15, 3.22, local)) * Math.PI) * 7.0
    );

    drawRealScreenStage(IMG.jsArr, {
      x: lerp(1360, 960, spIn), y: 568, w: 1540, h: 962,
      zoom, focusX: clamp(fx, 0.15, 0.85), focusY: fy,
      scale: 0.94 + a.drums * 0.015,
      rotDeg: lerp(-3.0, 1.2, local / 3.26),
      blurPx: blur,
      glint: (local * 0.35) % 1,
      crossImg: IMG.jsASolo,
      crossT: soloT,
      crossMode: 'fade',
      highlightRect: soloT > 0.4 && panRight < 0.45 ? {
        nx: 0.015, ny: 0.33, nw: 0.195, nh: 0.175,
        color: '#EA580C', label: '真实 S 单听激活', alpha: soloT * (1 - panRight * 2),
      } : null,
    });

    // Cursor clicking real orange 'S' solo button at local = 1.38s
    if (local < 2.05) {
      const cm = easeOutExpo(invLerp(0.45, 1.32, local));
      drawCursorAndRipple(lerp(980, 632, cm), lerp(680, 462, cm), local - 1.38, 1 - invLerp(1.7, 2.05, local));
    }

    const cEl = document.getElementById('s6-callout');
    const cSp = spring(local - 0.22, 250, 19);
    cEl.style.opacity = clamp(invLerp(0.18, 0.42, local)).toFixed(3);
    cEl.style.transform = `translateY(${lerp(42, 0, cSp).toFixed(1)}px)`;
    const tag = document.getElementById('s6-solo-tag');
    tag.textContent = local >= 1.42 ? '● SOLO: 鼓 + 橡皮低音' : '5 步成曲 · -14 LUFS';
    tag.style.background = local >= 1.42 ? '#FFF7ED' : '#ECFDF5';
    tag.style.color = local >= 1.42 ? '#EA580C' : '#059669';
  }

  // S07: 22.500s - 26.250s (Bar 13-14, 3.75s) — DROP CLIMAX! Real Beat-Snap + Keynote Rapid Cuts!
  function renderS07(t, a) {
    const local = t - 22.50; // 0..3.75 (8 beats total!)

    // First 3 beats (0.00s - 1.406s, Bar 13.1..13.3): MASSIVE DROP into REAL JsonCut Beat-Snap Timeline (jcSnap)!
    if (local < 1.40625) {
      drawWhiteStudioBg(t, a, 'SNAP', local / 1.41, 'blue');
      showEditorial('05 / SYNERGY · 音画合一', '一行 sheetSrc，真实拍点刻度自动对齐', 'BAR 13 · DROP', 'dot-blue', 1);
      const sp = spring(local, 360, 16);
      drawRealScreenStage(IMG.jcSnap, {
        x: 960, y: 568, w: 1560, h: 975,
        zoom: lerp(1.15, 2.05, easeOutExpo(invLerp(0.05, 0.95, local))),
        focusX: lerp(0.50, 0.44, easeOutExpo(invLerp(0.05, 0.95, local))),
        focusY: lerp(0.56, 0.85, easeOutExpo(invLerp(0.05, 0.95, local))),
        scale: lerp(0.86, 0.98, clamp(sp)) + a.drums * 0.025,
        rotDeg: lerp(3.5, 0, clamp(sp)),
        blurPx: local < 0.14 ? (1 - local / 0.14) * 10 : 0,
        glint: (local * 0.8) % 1,
        highlightRect: {
          nx: 0.18, ny: 0.76, nw: 0.54, nh: 0.22,
          color: '#2563EB', label: '真实 JsonSound 拍点刻度 + 磁吸对齐', alpha: clamp(invLerp(0.25, 0.55, local)),
        },
      });
      return;
    }

    // Beats 4..8 (1.406s - 3.750s): APPLE KEYNOTE RAPID-FIRE BEAT-LOCKED KINETIC CUTS!
    // Each card punches on exact musical beat (0.46875s each!) with bold high-contrast studio palette + tilted real-capture inset!
    const cuts = [
      { start: 1.40625, end: 1.87500, bg: '#0F172A', fg: '#FFFFFF', acc: '#3B82F6', big: '<100ms', sub: '修改 JSON 实时热更新', img: IMG.jcHot },
      { start: 1.87500, end: 2.34375, bg: '#2563EB', fg: '#FFFFFF', acc: '#BFDBFE', big: '画布 Pin', sub: '直点坐标 · AI 闭环精修', img: IMG.jcRes },
      { start: 2.34375, end: 2.81250, bg: '#EF4444', fg: '#FFFFFF', acc: '#FECACA', big: '听音 · 编曲', sub: '真实拆层认拍 · 5 步出声', img: IMG.jsListen },
      { start: 2.81250, end: 3.28125, bg: '#FFFFFF', fg: '#0F172A', acc: '#2563EB', big: 'MP4 & CapCut', sub: '一键导出成片或剪映草稿', img: IMG.jsArr },
      { start: 3.28125, end: 3.75000, bg: '#F8FAFC', fg: '#0F172A', acc: '#EF4444', big: '{  SYNC  }', sub: '代码即画面 · 节拍即剪辑', img: null },
    ];
    let cur = cuts[cuts.length - 1];
    for (const c of cuts) {
      if (local >= c.start && local < c.end) { cur = c; break; }
    }
    const dt = local - cur.start;
    const sp = spring(dt, 420, 18);

    ctx.fillStyle = cur.bg;
    ctx.fillRect(0, 0, 1920, 1080);

    // Tilted Real-Capture Preview Card flying on the right for visual authenticity!
    if (cur.img && cur.img.complete) {
      drawRealScreenStage(cur.img, {
        x: lerp(1520, 1340, sp), y: 540, w: 940, h: 588,
        zoom: 1.12, focusX: 0.5, focusY: 0.5,
        scale: lerp(0.84, 1.0, clamp(sp)) + a.drums * 0.02,
        rotDeg: lerp(8, -3.5, clamp(sp)),
        blurPx: dt < 0.08 ? (1 - dt / 0.08) * 12 : 0,
        glint: dt * 2,
      });

      // Bold Kinetic Typography on left
      ctx.save();
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = cur.acc;
      ctx.font = '800 22px "Cascadia Code", monospace';
      ctx.fillText('REAL-WORKFLOW POWER', 110, 410 + lerp(30, 0, clamp(sp)));
      ctx.fillStyle = cur.fg;
      ctx.font = '900 108px "Noto Sans SC", sans-serif';
      ctx.fillText(cur.big, 106, 520 + lerp(50, 0, clamp(sp)));
      ctx.font = '700 34px "Noto Sans SC", sans-serif';
      ctx.globalAlpha = 0.88;
      ctx.fillText(cur.sub, 110, 626 + lerp(36, 0, clamp(sp)));
      ctx.restore();
    } else {
      // Final beat 14.4 kinetic convergence into { SYNC } before Grand White Outro!
      const sc = lerp(0.72, 1.08, sp);
      ctx.save();
      ctx.translate(960, 540);
      ctx.scale(sc, sc);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0F172A';
      ctx.font = '900 132px "Cascadia Code", sans-serif';
      ctx.fillText(cur.big, 0, -24);
      ctx.fillStyle = '#2563EB';
      ctx.font = '800 38px "Noto Sans SC", sans-serif';
      ctx.fillText(cur.sub, 0, 88);
      ctx.restore();
    }
  }

  // S08: 26.250s - 30.000s (Bar 15 + 1.875s Tail, 3.75s) — Pure White High-End Finale!
  function renderS08(t, a) {
    const local = t - 26.25; // 0..3.75
    drawWhiteStudioBg(t, a, '', 0, 'neutral');

    const spI = spring(local, 230, 17);
    const spText = easeOutExpo(invLerp(0.14, 0.75, local));
    const spPill = spring(local - 0.65, 220, 18);

    // Expanding crisp shock ring on Bar 15.1 final hit
    if (local < 0.7) {
      const p = local / 0.7;
      ctx.save();
      ctx.strokeStyle = `rgba(37, 99, 235, ${(1 - p) * 0.28})`;
      ctx.lineWidth = lerp(5, 1, p);
      ctx.beginPath();
      ctx.arc(960, 410, lerp(80, 720, easeOutExpo(p)), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Twin Official Ceramic Icons side-by-side
    const iconY = 390 + lerp(36, 0, spI);
    const iconSz = 200 * lerp(0.75, 1.0, clamp(spI));
    const starS = 1 + a.master * 0.25;
    drawOfficialJsonCutIcon(960 - 156, iconY, iconSz, Math.sin(local * 2.2) * 0.65, starS);

    const amp = clamp(a.master * 1.15, 0.22, 1.0);
    drawOfficialJsonSoundIcon(960 + 156, iconY, iconSz, [
      0.30 + amp * 0.22,
      0.56 + amp * 0.30,
      0.80 + amp * 0.24,
      0.56 + amp * 0.30,
      0.30 + amp * 0.22,
    ], starS);

    ctx.save();
    ctx.fillStyle = '#94A3B8';
    ctx.font = '300 48px "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha = clamp(spI);
    ctx.fillText('×', 960, iconY);
    ctx.restore();

    // Brand Wordmark
    ctx.save();
    ctx.globalAlpha = spText;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 84px "Noto Sans SC", sans-serif';
    const ty = 588 + lerp(28, 0, spText);
    // Draw colored segments cleanly
    const parts = [
      { txt: 'Json', col: '#0F172A' },
      { txt: 'Cut',  col: '#2563EB' },
      { txt: '  ·  ', col: '#CBD5E1' },
      { txt: 'Json', col: '#0F172A' },
      { txt: 'Sound', col: '#EF4444' },
    ];
    let totalW = 0;
    parts.forEach((p) => { p.w = ctx.measureText(p.txt).width; totalW += p.w; });
    let curX = 960 - totalW / 2;
    ctx.textAlign = 'left';
    parts.forEach((p) => {
      ctx.fillStyle = p.col;
      ctx.fillText(p.txt, curX, ty);
      curX += p.w;
    });

    // Slogan
    ctx.textAlign = 'center';
    ctx.fillStyle = '#475569';
    ctx.font = '700 32px "Noto Sans SC", sans-serif';
    ctx.fillText('让 AI 看得懂剪辑，听得懂节奏', 960, 672 + lerp(22, 0, spText));
    ctx.restore();

    // Authentic Dogfooding Badge
    const bp = clamp(invLerp(0.62, 0.95, local));
    ctx.save();
    ctx.globalAlpha = bp;
    const by = 776 + lerp(22, 0, spPill);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.beginPath();
    ctx.roundRect(960 - 390, by - 25, 780, 50, 25);
    ctx.fill(); ctx.stroke();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#2563EB';
    ctx.font = '700 18px "Cascadia Code", "Noto Sans SC", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('✦  100% 真实界面实拍  ·  配乐由 JsonSound 原创  ·  工程由 JsonCut 组装', 960, by);
    ctx.restore();
  }

  // Master Router (exact 128 BPM bar boundaries!)
  function renderFrame(frame) {
    const t = frame / FPS;
    const a = getAudio(frame);
    hideOverlays();

    if (t < 1.875)       renderS01(t, a);
    else if (t < 3.750)  renderS02(t, a);
    else if (t < 9.375)  renderS03(t, a);
    else if (t < 13.125) renderS04(t, a);
    else if (t < 18.750) renderS05(t, a);
    else if (t < 22.500) renderS06(t, a);
    else if (t < 26.250) renderS07(t, a);
    else                 renderS08(t, a);
  }

  window.setAudioEnv = (data) => { ENV = data; };
  window.renderFrame = renderFrame;
})();
