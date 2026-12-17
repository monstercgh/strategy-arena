// Strategy Arena - Mobile-First Touch Canvas Charts (Zero Dependencies)
// Supports Retina DPR scaling, Touch Scrubbing (top-bar readout, pan-y scroll safe),
// ResizeObserver auto-refit, L4/L5 survival dual bars, and 6-regime mastery radar.

const LIGHT_PALETTE = {
  bg: '#ffffff',
  grid: 'rgba(15, 23, 42, 0.08)',
  refLine: 'rgba(15, 23, 42, 0.28)',
  axisText: '#64748b',
  crosshair: 'rgba(15, 23, 42, 0.45)',
  dotStroke: '#ffffff',
  radarFill: 'rgba(2, 132, 199, 0.18)',
  radarStroke: '#0284c7',
  radarGrid: 'rgba(15, 23, 42, 0.12)',
  radarMidGrid: 'rgba(15, 23, 42, 0.26)',
  radarLabel: '#1e293b',
};

const DARK_PALETTE = {
  bg: '#0d1117',
  grid: 'rgba(148, 163, 184, 0.14)',
  refLine: 'rgba(148, 163, 184, 0.36)',
  axisText: '#8b949e',
  crosshair: 'rgba(226, 232, 240, 0.55)',
  dotStroke: '#0d1117',
  radarFill: 'rgba(56, 189, 248, 0.24)',
  radarStroke: '#38bdf8',
  radarGrid: 'rgba(148, 163, 184, 0.18)',
  radarMidGrid: 'rgba(148, 163, 184, 0.34)',
  radarLabel: '#cbd5e1',
};

function getPalette() {
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark') {
    return DARK_PALETTE;
  }
  return LIGHT_PALETTE;
}

const cleanupRegistry = new WeakMap();

function registerCleanup(el, fn) {
  const prev = cleanupRegistry.get(el);
  if (typeof prev === 'function') {
    try {
      prev();
    } catch {
      // ignore
    }
  }
  cleanupRegistry.set(el, fn);
}

function getDpr() {
  if (typeof window === 'undefined') return 1;
  return Math.min(window.devicePixelRatio || 1, 3);
}

function formatTick(val, suffix = '') {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  let numStr;
  if (abs >= 100) numStr = val.toFixed(0);
  else if (abs >= 10) numStr = val.toFixed(1);
  else numStr = val.toFixed(2);
  return `${numStr}${suffix}`;
}

export function renderMultiLineChart(canvas, seriesList, labels, opts = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { destroy() {}, redraw() {}, setHidden() {} };
  }

  const heightCss = Number(opts.height || 204);
  const ySuffix = opts.ySuffix || '';
  const showZeroLine = Boolean(opts.zeroLine);
  const baseLine = Number.isFinite(opts.baseLine) ? opts.baseLine : null;
  const dividerIndex = Number.isInteger(opts.dividerIndex) ? opts.dividerIndex : null;
  const dividerLabel = opts.dividerLabel || 'T0 建仓';
  const onScrub = typeof opts.onScrub === 'function' ? opts.onScrub : null;
  const hiddenSet = new Set(opts.hiddenKeys || []);

  // Ensure vertical page scroll never jams on mobile
  canvas.style.touchAction = 'pan-y';
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = `${heightCss}px`;

  let activeIdx = null;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let pointerActive = false;
  let scrubbing = false;
  let lastRect = { width: 340, padLeft: 42, padRight: 12 };

  const visibleSeries = () =>
    (seriesList || []).filter((s) => s && Array.isArray(s.data) && !hiddenSet.has(s.key || s.name));

  function emitReadout(idx) {
    if (!onScrub) return;
    const len = (labels || []).length;
    if (len === 0) return;
    const safeIdx = Math.max(0, Math.min(len - 1, idx ?? len - 1));
    const values = (seriesList || []).map((s) => ({
      key: s.key || s.name,
      name: s.name,
      color: s.color,
      hidden: hiddenSet.has(s.key || s.name),
      value: s.data?.[safeIdx] ?? null,
    }));
    onScrub({
      index: safeIdx,
      isScrubbing: idx !== null,
      label: labels[safeIdx] ?? '',
      values,
    });
  }

  function draw() {
    const parentWidth = canvas.parentElement?.clientWidth || canvas.clientWidth || 340;
    const widthCss = Math.max(240, Math.floor(parentWidth));
    const dpr = getDpr();

    if (canvas.width !== Math.round(widthCss * dpr) || canvas.height !== Math.round(heightCss * dpr)) {
      canvas.width = Math.round(widthCss * dpr);
      canvas.height = Math.round(heightCss * dpr);
    }

    const ctx = canvas.getContext('2d');
    const PALETTE = getPalette();
    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = opts.bg || PALETTE.bg;
    ctx.fillRect(0, 0, widthCss, heightCss);

    const padTop = 12;
    const padBottom = 24;
    const padLeft = 44;
    const padRight = 12;
    const plotW = Math.max(10, widthCss - padLeft - padRight);
    const plotH = Math.max(10, heightCss - padTop - padBottom);
    lastRect = { width: widthCss, padLeft, padRight, plotW };

    const vis = visibleSeries();
    const n = (labels || []).length;

    if (n < 2 || vis.length === 0) {
      ctx.fillStyle = PALETTE.axisText;
      ctx.font = '12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('暂无可显示曲线（请点击上方图例开启）', widthCss / 2, heightCss / 2);
      ctx.restore();
      return;
    }

    // Compute Y bounds
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of vis) {
      for (let i = 0; i < n; i++) {
        const v = s.data[i];
        if (Number.isFinite(v)) {
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
      }
    }
    if (showZeroLine) {
      minY = Math.min(minY, 0);
      maxY = Math.max(maxY, 0);
    }
    if (baseLine !== null) {
      minY = Math.min(minY, baseLine);
      maxY = Math.max(maxY, baseLine);
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
      minY = 0;
      maxY = 1;
    }
    if (maxY - minY < 1e-5) {
      minY -= 1;
      maxY += 1;
    } else {
      const pad = (maxY - minY) * 0.08;
      minY -= pad;
      maxY += pad;
    }

    const xOf = (i) => padLeft + (i / (n - 1)) * plotW;
    const yOf = (v) => padTop + (1 - (v - minY) / (maxY - minY)) * plotH;

    // Horizontal grid & Y labels (4 ticks)
    const ticks = 4;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= ticks; t++) {
      const ratio = t / ticks;
      const val = maxY - ratio * (maxY - minY);
      const y = padTop + ratio * plotH;

      ctx.strokeStyle = PALETTE.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(widthCss - padRight, y);
      ctx.stroke();

      ctx.fillStyle = PALETTE.axisText;
      ctx.fillText(formatTick(val, ySuffix), padLeft - 6, y);
    }

    // Reference dashed line (0 or baseLine)
    const drawRef = (refVal) => {
      if (refVal < minY || refVal > maxY) return;
      const y = yOf(refVal);
      ctx.strokeStyle = PALETTE.refLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(widthCss - padRight, y);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    if (showZeroLine) drawRef(0);
    if (baseLine !== null) drawRef(baseLine);

    // Optional live-playback divider (for L4/L5 T+6M / T+12M chart continuation)
    if (dividerIndex !== null && dividerIndex > 0 && dividerIndex < n - 1) {
      const dx = xOf(dividerIndex);
      const isDark =
        typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-theme') === 'dark';
      ctx.save();
      ctx.fillStyle = isDark ? 'rgba(96, 165, 250, 0.07)' : 'rgba(37, 99, 235, 0.045)';
      ctx.fillRect(dx, padTop, widthCss - padRight - dx, plotH);

      ctx.strokeStyle = isDark ? 'rgba(96, 165, 250, 0.65)' : 'rgba(37, 99, 235, 0.55)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(dx, padTop);
      ctx.lineTo(dx, heightCss - padBottom);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '600 10px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = isDark ? '#93c5fd' : '#1d4ed8';
      ctx.textAlign = dx > widthCss - 72 ? 'right' : 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(dividerLabel, dx > widthCss - 72 ? dx - 4 : dx + 4, padTop + 2);
      ctx.restore();
    }

    // X-axis sparse labels (start, mid1, mid2, end)
    ctx.fillStyle = PALETTE.axisText;
    ctx.textBaseline = 'top';
    const xIndices = [0, Math.floor((n - 1) / 3), Math.floor(((n - 1) * 2) / 3), n - 1];
    const seenX = new Set();
    for (const idx of xIndices) {
      if (seenX.has(idx)) continue;
      seenX.add(idx);
      const x = xOf(idx);
      ctx.textAlign = idx === 0 ? 'left' : idx === n - 1 ? 'right' : 'center';
      ctx.fillText(labels[idx] || '', x, heightCss - padBottom + 6);
    }

    // Draw series lines
    for (const s of vis) {
      ctx.save();
      ctx.strokeStyle = s.color || '#38bdf8';
      ctx.lineWidth = s.width || 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (Array.isArray(s.dash)) ctx.setLineDash(s.dash);

      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        const v = s.data[i];
        if (!Number.isFinite(v)) {
          started = false;
          continue;
        }
        const x = xOf(i);
        const y = yOf(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Active crosshair & dots during Touch Scrubbing
    if (activeIdx !== null && activeIdx >= 0 && activeIdx < n) {
      const cx = xOf(activeIdx);
      ctx.save();
      ctx.strokeStyle = PALETTE.crosshair;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, heightCss - padBottom);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const s of vis) {
        const v = s.data[activeIdx];
        if (!Number.isFinite(v)) continue;
        const cy = yOf(v);
        ctx.fillStyle = s.color || '#38bdf8';
        ctx.beginPath();
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = PALETTE.dotStroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  function clientXToIdx(clientX) {
    const rect = canvas.getBoundingClientRect();
    const relX = clientX - rect.left;
    const ratio = (relX - lastRect.padLeft) / Math.max(1, lastRect.plotW);
    const n = (labels || []).length;
    return Math.max(0, Math.min(n - 1, Math.round(ratio * (n - 1))));
  }

  const onPointerDown = (e) => {
    pointerActive = true;
    scrubbing = false;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
  };

  const onPointerMove = (e) => {
    if (!pointerActive) return;
    const dx = Math.abs(e.clientX - pointerStartX);
    const dy = Math.abs(e.clientY - pointerStartY);
    if (!scrubbing) {
      // Activate horizontal scrub only when horizontal intent > 8px and dominates vertical
      if (dx > 8 && dx > dy) {
        scrubbing = true;
      } else {
        return;
      }
    }
    const idx = clientXToIdx(e.clientX);
    if (idx !== activeIdx) {
      activeIdx = idx;
      draw();
      emitReadout(activeIdx);
    }
  };

  const onPointerUp = (e) => {
    if (pointerActive && !scrubbing) {
      // Single tap snaps to nearest point briefly
      const idx = clientXToIdx(e.clientX);
      activeIdx = idx;
      draw();
      emitReadout(activeIdx);
    } else if (scrubbing && !opts.stickyScrub) {
      activeIdx = null;
      draw();
      emitReadout(null);
    }
    pointerActive = false;
    scrubbing = false;
  };

  const onPointerCancel = () => {
    pointerActive = false;
    scrubbing = false;
    if (!opts.stickyScrub) {
      activeIdx = null;
      draw();
      emitReadout(null);
    }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);

  let ro = null;
  if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
    ro = new ResizeObserver(() => draw());
    ro.observe(canvas.parentElement);
  }

  const destroy = () => {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    if (ro) ro.disconnect();
  };

  registerCleanup(canvas, destroy);
  draw();
  emitReadout(null);

  return {
    destroy,
    redraw: draw,
    setHidden(keys) {
      hiddenSet.clear();
      for (const k of keys || []) hiddenSet.add(k);
      draw();
      emitReadout(activeIdx);
    },
  };
}

function survivalTier(pct, dangerCutoff) {
  if (pct <= dangerCutoff + 15) return { cls: 'danger', color: '#dc2626', text: '危急' };
  if (pct <= 60) return { cls: 'warn', color: '#d97706', text: '预警' };
  return { cls: 'safe', color: '#16a34a', text: '安全' };
}

export function renderSurvivalDualBar(container, marginPct, lpPct) {
  if (!container) return;
  const m = Math.max(0, Math.min(100, Number(marginPct ?? 100)));
  const lp = Math.max(0, Math.min(100, Number(lpPct ?? 100)));
  const mTier = survivalTier(m, 20);
  const lpTier = survivalTier(lp, 10);

  container.innerHTML = `
    <div class="survival-bars">
      <div class="survival-item">
        <div class="survival-head">
          <span>保证金维持率 <small>(红线20%)</small></span>
          <strong style="color:${mTier.color}">${m.toFixed(0)}% · ${mTier.text}</strong>
        </div>
        <div class="survival-track">
          <div class="survival-cutoff" style="left:20%"></div>
          <div class="survival-fill" style="width:${m}%;background:${mTier.color}"></div>
        </div>
      </div>
      <div class="survival-item">
        <div class="survival-head">
          <span>LP 耐心值 <small>(红线0%)</small></span>
          <strong style="color:${lpTier.color}">${lp.toFixed(0)}% · ${lpTier.text}</strong>
        </div>
        <div class="survival-track">
          <div class="survival-fill" style="width:${lp}%;background:${lpTier.color}"></div>
        </div>
      </div>
    </div>
  `;
}

export function renderMasteryRadar(canvas, masteryMap, labels) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { destroy() {}, redraw() {} };
  }

  const keys = Object.keys(labels || masteryMap || {});
  const sizeCss = 268;
  canvas.style.display = 'block';
  canvas.style.margin = '0 auto';
  canvas.style.width = `${sizeCss}px`;
  canvas.style.height = `${sizeCss}px`;

  function draw() {
    const parentW = canvas.parentElement?.clientWidth || sizeCss;
    const dim = Math.min(sizeCss, Math.max(220, Math.floor(parentW - 16)));
    canvas.style.width = `${dim}px`;
    canvas.style.height = `${dim}px`;

    const dpr = getDpr();
    canvas.width = Math.round(dim * dpr);
    canvas.height = Math.round(dim * dpr);

    const ctx = canvas.getContext('2d');
    const PALETTE = getPalette();
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, dim, dim);

    const cx = dim / 2;
    const cy = dim / 2;
    const radius = dim * 0.34;
    const count = keys.length || 6;

    // Concentric polygon grid (25, 50, 75, 100)
    for (const pct of [0.25, 0.5, 0.75, 1.0]) {
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = cx + Math.cos(ang) * radius * pct;
        const y = cy + Math.sin(ang) * radius * pct;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = pct === 0.5 ? PALETTE.radarMidGrid : PALETTE.radarGrid;
      ctx.lineWidth = pct === 0.5 ? 1.2 : 1;
      ctx.stroke();
    }

    // Spokes & vertex labels
    ctx.font = '11px system-ui, -apple-system, sans-serif';
    for (let i = 0; i < count; i++) {
      const k = keys[i];
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
      const x = cx + Math.cos(ang) * radius;
      const y = cy + Math.sin(ang) * radius;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(x, y);
      ctx.strokeStyle = PALETTE.radarGrid;
      ctx.lineWidth = 1;
      ctx.stroke();

      const lx = cx + Math.cos(ang) * (radius + 24);
      const ly = cy + Math.sin(ang) * (radius + 20);
      const val = Math.round(Number(masteryMap?.[k] ?? 50));
      const labelTxt = `${labels?.[k] || k} ${val}`;
      ctx.fillStyle = PALETTE.radarLabel;
      ctx.textAlign = Math.abs(Math.cos(ang)) < 0.2 ? 'center' : Math.cos(ang) > 0 ? 'left' : 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelTxt, lx, ly);
    }

    // Data polygon
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const k = keys[i];
      const val = Math.max(5, Math.min(100, Number(masteryMap?.[k] ?? 50))) / 100;
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
      const x = cx + Math.cos(ang) * radius * val;
      const y = cy + Math.sin(ang) * radius * val;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = PALETTE.radarFill;
    ctx.fill();
    ctx.strokeStyle = PALETTE.radarStroke;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Dots
    for (let i = 0; i < count; i++) {
      const k = keys[i];
      const val = Math.max(5, Math.min(100, Number(masteryMap?.[k] ?? 50))) / 100;
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
      const x = cx + Math.cos(ang) * radius * val;
      const y = cy + Math.sin(ang) * radius * val;
      ctx.fillStyle = PALETTE.radarStroke;
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  let ro = null;
  if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
    ro = new ResizeObserver(() => draw());
    ro.observe(canvas.parentElement);
  }
  const destroy = () => {
    if (ro) ro.disconnect();
  };
  registerCleanup(canvas, destroy);
  draw();
  return { destroy, redraw: draw };
}
