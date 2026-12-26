// Zoomable, pannable canvas: drag, pinch, wheel, double-tap. Coordinates passed out are image pixels.
export class Viewer {
  constructor(canvas, { draw, tap, dragStart, drag }) {
    Object.assign(this, { canvas, ctx: canvas.getContext('2d'), draw, tap, dragStart, drag, img: null, s: 1, x: 0, y: 0, min: 1, margin: 12 });
    this.pointers = new Map();
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, (e) => this.up(e));
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))); }, { passive: false });
    canvas.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
      if (d && !e.altKey) { this.x += d[0]; this.y += d[1]; } else if (e.key === '+' || e.key === '=') this.zoomAt(this.w / 2, this.h / 2, 1.3);
      else if (e.key === '-') this.zoomAt(this.w / 2, this.h / 2, 1 / 1.3); else return;
      e.preventDefault(); this.limit(); this.render();
    });
  }
  set(img, margin = 12) { this.img = img; this.margin = margin; this.pointers.clear(); this.fit(); }
  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const d = Math.min(3, window.devicePixelRatio || 1), was = this.w ? this.toImage(this.w / 2, this.h / 2) : null, fitted = !this.w || this.s <= this.min * 1.01;
    this.w = w; this.h = h; this.canvas.width = w * d; this.canvas.height = h * d; this.d = d;
    if (!this.img) return;
    if (this.pending) { const p = this.pending; this.pending = null; this.fit(); this.focus(...p); } else if (fitted) this.fit();
    else { this.x = w / 2 - was[0] * this.s; this.y = h / 2 - was[1] * this.s; this.limit(); this.render(); }
  }
  fit() {
    if (!this.img || !this.w) return;
    this.min = Math.min((this.w - 2 * this.margin) / this.img.width, (this.h - 2 * this.margin) / this.img.height);
    this.s = this.min; this.x = this.y = 0; this.limit(); this.render();
  }
  toImage(px, py) { return [(px - this.x) / this.s, (py - this.y) / this.s]; }
  limit() {
    const f = (p, size, view) => (size <= view ? (view - size) / 2 : Math.min(view * 0.3, Math.max(view * 0.7 - size, p)));
    this.x = f(this.x, this.img.width * this.s, this.w); this.y = f(this.y, this.img.height * this.s, this.h);
  }
  zoomAt(px, py, k) {
    if (!this.img) return;
    cancelAnimationFrame(this.anim);
    const [ix, iy] = this.toImage(px, py);
    this.s = Math.min(this.min * 14, Math.max(this.min, this.s * k));
    this.x = px - ix * this.s; this.y = py - iy * this.s; this.limit(); this.render();
  }
  // Glide so that (x, y) is centred with `span` image pixels across the shorter side.
  focus(x, y, span, area = null) { // or so that an area [width, height] fits
    if (!this.canvas.clientWidth || !this.w) { this.pending = [x, y, span, area]; return; }
    cancelAnimationFrame(this.anim);
    const s1 = Math.max(this.min, area ? Math.min(this.w / area[0], this.h / area[1]) : Math.min(this.w, this.h) / span), [x0, y0] = this.toImage(this.w / 2, this.h / 2), s0 = this.s;
    const t0 = performance.now(), dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 320;
    const step = (t) => {
      const k = Math.min(1, Math.max(0, (t - t0) / dur)), e = 1 - (1 - k) ** 3;
      this.s = s0 * (s1 / s0) ** e;
      this.x = this.w / 2 - (x0 + (x - x0) * e) * this.s; this.y = this.h / 2 - (y0 + (y - y0) * e) * this.s;
      this.limit(); this.render();
      if (k < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }
  render() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      const c = this.ctx; c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, this.canvas.width, this.canvas.height);
      if (!this.img || !this.w) return;
      const k = this.d * this.s;
      c.setTransform(k, 0, 0, k, this.d * this.x, this.d * this.y);
      c.imageSmoothingEnabled = this.s < 4; c.drawImage(this.img, 0, 0);
      this.draw(c, 1 / this.s); // second argument: one screen pixel in image units
    });
  }
  down(e) {
    if (!this.img) return;
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    cancelAnimationFrame(this.anim);
    if (e.isPrimary) this.pointers.clear(); // a first finger is down, so older ones are gone even if we never heard
    this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (this.pointers.size === 1) {
      this.start = [e.offsetX, e.offsetY]; this.moved = false;
      this.grab = this.dragStart?.(...this.toImage(e.offsetX, e.offsetY), 1 / this.s) ?? null;
    } else { this.moved = true; this.grab = null; }
  }
  move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const q = [e.offsetX, e.offsetY], others = [...this.pointers].filter(([id]) => id !== e.pointerId);
    if (!this.moved && Math.hypot(q[0] - this.start[0], q[1] - this.start[1]) < 7) return;
    this.moved = true;
    if (others.length) {
      const o = others[0][1], before = Math.hypot(p[0] - o[0], p[1] - o[1]), after = Math.hypot(q[0] - o[0], q[1] - o[1]);
      this.x += (q[0] - p[0]) / 2; this.y += (q[1] - p[1]) / 2;
      this.zoomAt((q[0] + o[0]) / 2, (q[1] + o[1]) / 2, after / Math.max(1, before));
    } else if (this.grab !== null) { this.drag(this.grab, (q[0] - p[0]) / this.s, (q[1] - p[1]) / this.s); this.render(); }
    else { this.x += q[0] - p[0]; this.y += q[1] - p[1]; this.limit(); this.render(); }
    this.pointers.set(e.pointerId, q);
  }
  up(e) {
    if (!this.pointers.delete(e.pointerId) || this.moved || e.type === 'pointercancel') return;
    this.tap?.(...this.toImage(e.offsetX, e.offsetY), 1 / this.s);
  }
}
