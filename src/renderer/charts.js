'use strict';
// 轻量 Canvas 图表：实时折线图（上行/下行）与柱状图，无第三方依赖
(function () {
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

  function fmtBytes(n) {
    if (!n || n < 0) return '0 B';
    let i = 0;
    while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 100 || i === 0 ? 0 : n >= 10 ? 1 : 2)} ${UNITS[i]}`;
  }
  function niceMax(v, minimum) {
    v = Math.max(v, minimum);
    let u = 0;
    while (v / 1024 ** u >= 1024 && u < 4) u++;
    const n = v / 1024 ** u;
    const p = 10 ** Math.floor(Math.log10(n));
    const steps = [1, 2, 2.5, 5, 10];
    const m = steps.find(s => s * p >= n) * p;
    return m * 1024 ** u;
  }
  function setup(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }
  function tipEl(wrap) {
    let t = wrap.querySelector('.chart-tip');
    if (!t) { t = document.createElement('div'); t.className = 'chart-tip'; wrap.appendChild(t); }
    return t;
  }
  function placeTip(tip, wrap, x, y) {
    tip.style.display = 'block';
    const W = wrap.clientWidth;
    const tw = tip.offsetWidth;
    tip.style.left = Math.min(Math.max(4, x + 12), W - tw - 4) + 'px';
    tip.style.top = Math.max(4, y - 10) + 'px';
  }
  const pad2 = (n) => String(n).padStart(2, '0');

  class LineChart {
    constructor(canvas, opts = {}) {
      this.canvas = canvas; this.wrap = canvas.parentElement;
      this.window = opts.window || 300;   // 秒
      this.points = [];
      this.hover = null;
      this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(canvas);
      canvas.addEventListener('mousemove', (e) => { const r = canvas.getBoundingClientRect(); this.hover = e.clientX - r.left; this.draw(); });
      canvas.addEventListener('mouseleave', () => { this.hover = null; tipEl(this.wrap).style.display = 'none'; this.draw(); });
    }
    setData(points) { this.points = points || []; this.draw(); }
    destroy() { this.ro.disconnect(); }
    draw() {
      if (!this.canvas.isConnected) return;
      const { ctx, w, h } = setup(this.canvas);
      if (w < 10 || h < 10) return;
      const L = 64, R = 8, T = 8, B = 22;
      const pw = w - L - R, ph = h - T - B;
      const now = this.points.length ? this.points[this.points.length - 1].t : Date.now();
      const t0 = now - this.window * 1000;
      const pts = this.points.filter(p => p.t >= t0);
      let mx = 0;
      for (const p of pts) mx = Math.max(mx, p.u, p.d);
      const ymax = niceMax(mx * 1.15, 10 * 1024);
      const X = (t) => L + ((t - t0) / (this.window * 1000)) * pw;
      const Y = (v) => T + ph - (v / ymax) * ph;
      const grid = cssVar('--grid'), text3 = cssVar('--text-3'), border = cssVar('--border-2');
      const cDown = cssVar('--down'), cUp = cssVar('--up');

      ctx.font = '11px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const v = (ymax / 4) * i, y = Math.round(Y(v)) + 0.5;
        ctx.strokeStyle = i === 0 ? border : grid; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke();
        ctx.fillStyle = text3; ctx.textAlign = 'right';
        ctx.fillText(fmtBytes(v) + '/s', L - 8, y);
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      const mins = Math.round(this.window / 60);
      for (let i = 0; i <= mins; i++) {
        const t = t0 + i * 60000, x = X(t);
        ctx.fillStyle = text3;
        ctx.fillText(i === mins ? '现在' : `-${mins - i} 分`, Math.min(Math.max(x, L + 14), w - R - 14), T + ph + 6);
        if (i > 0 && i < mins) { ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, T); ctx.lineTo(Math.round(x) + 0.5, T + ph); ctx.stroke(); }
      }
      const series = [['d', cDown], ['u', cUp]];
      for (const [k, color] of series) {
        if (pts.length < 2) continue;
        ctx.beginPath();
        pts.forEach((p, i) => { const x = X(p.t), y = Y(p[k]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.stroke();
        ctx.lineTo(X(pts[pts.length - 1].t), Y(0)); ctx.lineTo(X(pts[0].t), Y(0)); ctx.closePath();
        ctx.globalAlpha = 0.08; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1;
      }
      const tip = tipEl(this.wrap);
      if (this.hover !== null && pts.length && this.hover >= L && this.hover <= w - R) {
        const t = t0 + ((this.hover - L) / pw) * this.window * 1000;
        let best = pts[0];
        for (const p of pts) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
        const x = Math.round(X(best.t)) + 0.5;
        ctx.strokeStyle = text3; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, T + ph); ctx.stroke(); ctx.setLineDash([]);
        for (const [k, color] of series) { ctx.fillStyle = color; ctx.fillRect(x - 3, Y(best[k]) - 3, 6, 6); }
        const d = new Date(best.t);
        tip.innerHTML = `<b>${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}</b>
          <div><span class="sw down"></span>下行 ${fmtBytes(best.d)}/s</div><div><span class="sw up"></span>上行 ${fmtBytes(best.u)}/s</div>`;
        placeTip(tip, this.wrap, x, 10);
      } else tip.style.display = 'none';
    }
  }

  class BarChart {
    constructor(canvas) {
      this.canvas = canvas; this.wrap = canvas.parentElement;
      this.labels = []; this.down = []; this.up = []; this.hover = -1;
      this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(canvas);
      canvas.addEventListener('mousemove', (e) => {
        const r = canvas.getBoundingClientRect();
        const i = this._index(e.clientX - r.left);
        if (i !== this.hover) { this.hover = i; this.draw(); }
      });
      canvas.addEventListener('mouseleave', () => { this.hover = -1; this.draw(); });
    }
    setData(labels, down, up) { this.labels = labels; this.down = down; this.up = up; this.draw(); }
    destroy() { this.ro.disconnect(); }
    _geom() {
      const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
      const L = 64, R = 8, T = 8, B = 22;
      return { w, h, L, R, T, B, pw: w - L - R, ph: h - T - B, n: Math.max(1, this.labels.length) };
    }
    _index(x) {
      const g = this._geom();
      if (x < g.L || x > g.w - g.R) return -1;
      return Math.min(g.n - 1, Math.floor(((x - g.L) / g.pw) * g.n));
    }
    draw() {
      if (!this.canvas.isConnected) return;
      const { ctx, w, h } = setup(this.canvas);
      if (w < 10 || h < 10) return;
      const g = this._geom();
      const grid = cssVar('--grid'), text3 = cssVar('--text-3'), border = cssVar('--border-2'), hover = cssVar('--hover');
      const cDown = cssVar('--down'), cUp = cssVar('--up');
      let mx = 0;
      for (let i = 0; i < g.n; i++) mx = Math.max(mx, this.down[i] || 0, this.up[i] || 0);
      const ymax = niceMax(mx * 1.1, 1024 * 1024);
      const Y = (v) => g.T + g.ph - (v / ymax) * g.ph;
      ctx.font = '11px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      const slot = g.pw / g.n;
      if (this.hover >= 0) { ctx.fillStyle = hover; ctx.fillRect(g.L + this.hover * slot, g.T, slot, g.ph); }
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const v = (ymax / 4) * i, y = Math.round(Y(v)) + 0.5;
        ctx.strokeStyle = i === 0 ? border : grid; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(g.L, y); ctx.lineTo(w - g.R, y); ctx.stroke();
        ctx.fillStyle = text3; ctx.textAlign = 'right'; ctx.fillText(fmtBytes(v), g.L - 8, y);
      }
      const bw = Math.max(1, Math.min(14, slot * 0.32));
      const every = Math.ceil(g.n / Math.max(1, Math.floor(g.pw / 46)));
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      for (let i = 0; i < g.n; i++) {
        const cx = g.L + slot * i + slot / 2;
        const d = this.down[i] || 0, u = this.up[i] || 0;
        ctx.fillStyle = cDown; ctx.fillRect(Math.round(cx - bw - 1), Y(d), bw, g.T + g.ph - Y(d));
        ctx.fillStyle = cUp; ctx.fillRect(Math.round(cx + 1), Y(u), bw, g.T + g.ph - Y(u));
        if (i % every === 0) { ctx.fillStyle = text3; ctx.fillText(this.labels[i], cx, g.T + g.ph + 6); }
      }
      const tip = tipEl(this.wrap);
      if (this.hover >= 0) {
        const i = this.hover;
        const d = this.down[i] || 0, u = this.up[i] || 0;
        tip.innerHTML = `<b>${this.labels[i]}</b><div><span class="sw down"></span>下载 ${fmtBytes(d)}</div>
          <div><span class="sw up"></span>上传 ${fmtBytes(u)}</div><div class="muted">合计 ${fmtBytes(d + u)}</div>`;
        placeTip(tip, this.wrap, g.L + slot * i + slot / 2, 10);
      } else tip.style.display = 'none';
    }
  }

  window.Charts = { LineChart, BarChart, fmtBytes };
})();
