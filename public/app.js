import { levelOf } from './engine.js';
import { Viewer } from './viewer.js';

const $ = (id) => document.getElementById(id);
const COLORS = { high: '#3ecf7c', medium: '#ffb92e', low: '#ff6f61', none: '#c9d2cd' };
const LABEL = { high: 'Likely', medium: 'Maybe', low: 'Unsure' };
const DASH = { high: [], medium: [9, 5], low: [2, 5], none: [] };

const S = {
  count: 1000, box: null, boxCanvas: null, pitch: 0, demo: false, // box: rectified picture
  crop: null,                    // {image, canvas, quad} while lining up corners
  photo: null, photoCanvas: null, pieces: [], matching: false,
  sel: null, spot: 0, oldMark: null, // selected piece, candidate index, earlier placed mark
  placed: [],                    // [{x, y, shape}] on the box, kept between photos and visits
};
let run = 0; // increases whenever running match jobs become obsolete
const wide = matchMedia('(min-width: 900px)');

/* ---------- workers ---------- */

const pool = Array.from({ length: Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1)) }, () => {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }), wait = new Map();
  w.onmessage = ({ data }) => { const p = wait.get(data.id); wait.delete(data.id); data.error ? p.no(new Error(data.error)) : p.ok(data.result); };
  w.onerror = (e) => { for (const p of wait.values()) p.no(new Error(e.message || 'Worker failed')); wait.clear(); };
  let id = 0;
  return (type, args) => new Promise((ok, no) => { wait.set(++id, { ok, no }); w.postMessage({ id, type, args }); });
});

async function eachInPool(items, job, mine) {
  const queue = [...items];
  await Promise.all(pool.map(async (call) => { while (queue.length && mine === run) await job(call, queue.shift()); }));
}

/* ---------- small helpers ---------- */

let statusTimer;
function status(text, ms = 0) {
  clearTimeout(statusTimer);
  $('status').hidden = !text; $('status').textContent = text || '';
  if (ms) statusTimer = setTimeout(() => status(''), ms);
}
const paint = () => new Promise((ok) => setTimeout(ok, 30));

function toCanvas({ width, height, data }) {
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return c;
}
async function readImage(blob, max) {
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    img.src = url; await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
    const { width, height, data } = g.getImageData(0, 0, c.width, c.height);
    return { canvas: c, image: { width, height, data } };
  } finally { URL.revokeObjectURL(url); }
}
function pickFile() {
  return new Promise((ok) => {
    const f = $('file'); f.value = '';
    f.onchange = () => ok(f.files[0] || null); f.click();
  });
}
async function guarded(fn, message) {
  try { await fn(); } catch (e) { console.error(e); status(message, 5000); }
}

const db = {
  open: () => new Promise((ok, no) => {
    const r = indexedDB.open('piece-finder', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  }),
  async do(mode, fn) {
    const d = await this.open();
    return new Promise((ok, no) => { const t = d.transaction('kv', mode), r = fn(t.objectStore('kv')); t.oncomplete = () => { d.close(); ok(r.result); }; t.onerror = () => no(t.error); });
  },
};
const savePlaced = () => db.do('readwrite', (s) => s.put(S.placed, 'placed')).catch(() => {});

/* ---------- geometry ---------- */

// Outline of a piece as it would lie on the box at candidate c.
function outlineOnBox(p, c) {
  const k = S.pitch / p.pitch * c.scale, cs = Math.cos(c.angle) * k, sn = Math.sin(c.angle) * k;
  return p.contour.map(([x, y]) => { const dx = x - p.cx, dy = y - p.cy; return [c.x + cs * dx - sn * dy, c.y + sn * dx + cs * dy]; });
}
function trace(ctx, pts) { pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); }
function contains(pts, x, y) {
  let k = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    if ((pts[i][1] > y) !== (pts[j][1] > y) && x < (pts[j][0] - pts[i][0]) * (y - pts[i][1]) / (pts[j][1] - pts[i][1]) + pts[i][0]) k = !k;
  return k;
}
// The alternatives worth trying: up to five, dropping those far less likely than the best.
const spots = (p) => (p?.result ? p.result.candidates.filter((c, i, a) => i < 5 && c.p >= Math.max(0.02, a[0].p * 0.08)) : []);
const levelFor = (p) => (p.result ? levelOf(p.result.confidence) : 'none');
const percent = (v) => `${Math.min(99, Math.max(1, Math.round(v * 100)))}%`;

/* ---------- drawing ---------- */

function badge(ctx, px, x, y, text, color, big, max = Infinity) {
  const r = Math.min((big ? 14 : 11) * px, max);
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = color; ctx.fill();
  ctx.lineWidth = 1.5 * px; ctx.strokeStyle = '#131917'; ctx.stroke();
  ctx.fillStyle = '#131917'; ctx.font = `700 ${r * 1.1}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + px * 0.5);
}
function outline(ctx, px, pts, color, dash, width) {
  ctx.beginPath(); trace(ctx, pts); ctx.lineJoin = 'round';
  ctx.setLineDash([]); ctx.lineWidth = (width + 2.5) * px; ctx.strokeStyle = '#131917b0'; ctx.stroke();
  ctx.setLineDash(dash.map((d) => d * px)); ctx.lineWidth = width * px; ctx.strokeStyle = color; ctx.stroke();
  ctx.setLineDash([]);
}

const piecesView = new Viewer($('cv-pieces'), {
  draw(ctx, px) {
    for (const p of S.pieces) {
      const lv = levelFor(p), on = p === S.sel;
      if (p.placed) { ctx.beginPath(); trace(ctx, p.contour); ctx.fillStyle = '#131917b8'; ctx.fill(); }
      outline(ctx, px, p.contour, on ? '#fff' : p.placed ? '#7d8a84' : COLORS[lv], on ? [] : DASH[lv], on ? 4 : 2.5);
      badge(ctx, px, p.cx, p.cy, p.placed ? '✓' : p.n, p.placed ? '#7d8a84' : COLORS[lv], on, p.pitch * 0.27);
    }
  },
  tap(x, y, px) {
    const near = S.pieces.map((p) => [contains(p.contour, x, y) ? 0 : Math.hypot(p.cx - x, p.cy - y), p]).sort((a, b) => a[0] - b[0])[0];
    if (near && (near[0] === 0 || near[0] < 26 * px)) select(near[1]);
    else { if (!S.sel && S.pieces.length) status('No piece outlined here. “Adjust” can pick up more.', 3000); select(null); }
  },
});

const boxView = new Viewer($('cv-box'), {
  draw(ctx, px) {
    if (S.crop) return drawCrop(ctx, px);
    for (const m of S.placed) { ctx.beginPath(); trace(ctx, m.shape); ctx.fillStyle = '#131917a0'; ctx.fill(); ctx.lineWidth = px; ctx.strokeStyle = '#a9b5ae'; ctx.stroke(); badge(ctx, px, m.x, m.y, '✓', m === S.oldMark ? '#fff' : '#7d8a84', m === S.oldMark); }
    const sel = S.sel;
    if (!sel || sel.placed) {
      for (const p of S.pieces) {
        const lv = levelFor(p);
        if (p.placed || (lv !== 'high' && lv !== 'medium')) continue;
        const c = p.result.candidates[0]; badge(ctx, px, c.x, c.y, p.n, COLORS[lv]);
      }
      return;
    }
    const list = spots(sel), shapes = list.map((c) => outlineOnBox(sel, c)), color = COLORS[levelFor(sel)];
    ctx.beginPath(); ctx.rect(0, 0, S.box.width, S.box.height); shapes.forEach((s) => trace(ctx, s)); ctx.fillStyle = '#131917a6'; ctx.fill('evenodd');
    list.map((c, i) => i).sort((a, b) => (a === S.spot) - (b === S.spot)).forEach((i) => {
      const on = i === S.spot, top = Math.min(...shapes[i].map((q) => q[1]));
      outline(ctx, px, shapes[i], on ? '#fff' : color, on ? [] : DASH[levelFor(sel)], on ? 4 : 2.5);
      badge(ctx, px, list[i].x, top - 14 * px, 'ABCDE'[i], on ? '#fff' : color, on);
    });
  },
  tap(x, y, px) {
    if (S.crop || !S.box) return;
    const close = (cx, cy) => Math.hypot(cx - x, cy - y) < Math.max(24 * px, S.pitch * 0.6);
    if (S.sel && !S.sel.placed) {
      const d = spots(S.sel).map((c, i) => [Math.hypot(c.x - x, c.y - y), i, c]).filter(([, , c]) => close(c.x, c.y)).sort((a, b) => a[0] - b[0])[0];
      if (d) return setSpot(d[1]);
      return select(null);
    }
    const mark = S.placed.find((m) => contains(m.shape, x, y));
    if (mark) { const p = S.pieces.find((q) => q.placed === mark); return p ? select(p) : selectMark(mark); }
    const hit = S.pieces.filter((p) => !p.placed && ['high', 'medium'].includes(levelFor(p)))
      .map((p) => [Math.hypot(p.result.candidates[0].x - x, p.result.candidates[0].y - y), p]).filter(([, p]) => close(p.result.candidates[0].x, p.result.candidates[0].y)).sort((a, b) => a[0] - b[0])[0];
    select(hit ? hit[1] : null);
  },
  // Corners first, then sides, then the middle. Returns the indices of the corners to move.
  dragStart(x, y, px) {
    if (!S.crop) return null;
    const { quad } = S.crop, sides = quad.map((q, i) => [q, quad[(i + 1) % 4]]);
    const room = Math.min(...sides.map(([a, b]) => Math.hypot(a.x - b.x, a.y - b.y))); // keep targets apart when small
    const corner = quad.map((q, i) => [Math.hypot(q.x - x, q.y - y), i]).sort((a, b) => a[0] - b[0])[0];
    if (corner[0] < Math.max(22 * px, Math.min(56 * px, room * 0.3))) return [corner[1]];
    const side = sides.map(([a, b], i) => {
      const dx = b.x - a.x, dy = b.y - a.y, t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return [Math.hypot(a.x + t * dx - x, a.y + t * dy - y), i];
    }).sort((a, b) => a[0] - b[0])[0];
    if (side[0] < Math.max(12 * px, Math.min(32 * px, room * 0.2))) return [side[1], (side[1] + 1) % 4];
    return contains(quad.map((q) => [q.x, q.y]), x, y) ? [0, 1, 2, 3] : null;
  },
  drag(ids, dx, dy) {
    const { quad, image } = S.crop, xs = ids.map((i) => quad[i].x), ys = ids.map((i) => quad[i].y);
    dx = Math.min(image.width - Math.max(...xs), Math.max(-Math.min(...xs), dx));
    dy = Math.min(image.height - Math.max(...ys), Math.max(-Math.min(...ys), dy));
    for (const i of ids) quad[i] = { x: quad[i].x + dx, y: quad[i].y + dy };
    cropLabel();
  },
});

function cropLabel() {
  const { quad, image: { width: w, height: h } } = S.crop;
  const whole = quad.every((q, i) => Math.abs(q.x - (i % 3 ? w : 0)) < 1 && Math.abs(q.y - (i > 1 ? h : 0)) < 1);
  $('crop-ok').textContent = whole ? 'Use whole photo' : 'Use selection';
}
function drawCrop(ctx, px) {
  const { quad, image } = S.crop, pts = quad.map((q) => [q.x, q.y]);
  ctx.beginPath(); ctx.rect(0, 0, image.width, image.height); trace(ctx, pts); ctx.fillStyle = '#131917b8'; ctx.fill('evenodd');
  outline(ctx, px, pts, '#f0e3bd', [], 2.5);
  for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, 15 * px, 0, 7); ctx.fillStyle = '#f0e3bd55'; ctx.fill(); ctx.lineWidth = 3 * px; ctx.strokeStyle = '#f0e3bd'; ctx.stroke(); }
  ctx.lineCap = 'round'; ctx.lineWidth = 8 * px;
  pts.forEach(([x, y], i) => { // grips on the sides
    const [u, v] = pts[(i + 1) % 4], l = Math.hypot(u - x, v - y) || 1, k = Math.min(14 * px, l * 0.1) / l, mx = (x + u) / 2, my = (y + v) / 2;
    ctx.beginPath(); ctx.moveTo(mx - (u - x) * k, my - (v - y) * k); ctx.lineTo(mx + (u - x) * k, my + (v - y) * k); ctx.stroke();
  });
  ctx.lineCap = 'butt';
}

function drawThumbs() {
  const p = S.sel, a = $('th-piece').getContext('2d'), b = $('th-box').getContext('2d'), N = 168;
  for (const g of [a, b]) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, N, N); }
  const c = p ? p.placed?.spot || spots(p)[S.spot] : null;
  const span = 1.9; // pieces across the thumbnail
  if (p) {
    const k = N / (span * p.pitch); a.translate(N / 2, N / 2); a.rotate(c?.angle || 0); a.scale(k, k); a.translate(-p.cx, -p.cy);
    a.beginPath(); trace(a, p.contour); a.clip(); a.drawImage(S.photoCanvas, 0, 0);
  }
  const at = c || S.oldMark;
  if (at) {
    const k = N / (span * S.pitch); b.translate(N / 2, N / 2); b.scale(k, k); b.translate(-at.x, -at.y); b.drawImage(S.boxCanvas, 0, 0);
    outline(b, 1 / k, p ? outlineOnBox(p, c) : S.oldMark.shape, '#fff', [], 3);
  }
}

/* ---------- state -> screen ---------- */

function update() {
  const has = S.pieces.length > 0 || S.photo;
  document.body.dataset.view = S.view;
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === S.view));
  $('box-empty').hidden = !!(S.box || S.crop); $('crop-bar').hidden = !S.crop; $('reset').hidden = !S.box;
  $('pieces-empty').hidden = !!has; $('need-box').hidden = !!S.box; $('add-pieces').disabled = !S.box; $('demo-pieces').hidden = !(S.demo && S.box);
  $('pieces-bar').hidden = !has; if (!has) $('adjust-bar').hidden = true;
  const n = { high: 0, medium: 0, low: 0 };
  for (const p of S.pieces) if (p.result && !p.placed) n[levelFor(p)]++;
  $('legend').innerHTML = Object.keys(n).map((k) => `<span class="lv ${k}">${n[k]} ${LABEL[k].toLowerCase()}</span>`).join('');

  const p = S.sel, m = S.oldMark; $('card').hidden = !p && !m;
  if (p || m) {
    const list = p && !p.placed ? spots(p) : [], lv = p ? levelFor(p) : 'none', c = list[S.spot];
    $('c-title').textContent = p ? `Piece ${p.n}` : 'Placed earlier';
    $('c-level').className = lv === 'none' || p.placed ? '' : `lv ${lv}`;
    $('c-level').textContent = !p ? '' : p.placed ? 'Placed' : lv === 'none' ? '' : LABEL[lv];
    let text = '';
    if (!p) text = 'This spot is taken, so other pieces won’t be suggested here.';
    else if (p.placed) text = 'This spot is no longer suggested for other pieces.';
    else if (!p.result) text = 'Still searching…';
    else if (!c) text = 'No match found. Try a sharper close-up.';
    else {
      const d = Math.round(c.angle * 180 / Math.PI / 5) * 5;
      text = Math.abs(d) < 8 ? 'Already the right way up.' : `Turn ${Math.abs(d)}° ${d > 0 ? 'clockwise ↻' : 'counterclockwise ↺'}.`;
      if (p.suspect === 'merged') text += ' This may be two pieces touching, so don’t rely on it.';
      else if (p.suspect) text += ' Only part of this piece was outlined. Try “Adjust”.';
      else if (lv === 'low') text += ' Many spots look alike, so treat these as hints.';
    }
    $('c-text').textContent = text;
    $('c-spots').replaceChildren(...list.map((s, i) => {
      const b = document.createElement('button'); b.textContent = `${'ABCDE'[i]} ${percent(s.p)}`; b.setAttribute('aria-pressed', i === S.spot); b.onclick = () => setSpot(i); return b;
    }));
    $('placed').textContent = !p || p.placed ? 'Undo placed' : list.length > 1 ? `Placed at ${'ABCDE'[S.spot]}` : 'Mark as placed';
    $('placed').disabled = !!p && !p.placed && !c;
    for (const id of ['prev', 'next']) $(id).disabled = S.pieces.length < (p ? 2 : 1);
    drawThumbs();
  }
  piecesView.render(); boxView.render();
}

function show(view) {
  S.view = view; update();
}
// With several plausible spots, frame them all; otherwise zoom to the one.
function focusSpots() {
  const list = S.sel && !S.sel.placed ? spots(S.sel) : [];
  if (list.length < 2) return focusSpot();
  const xs = list.map((c) => c.x), ys = list.map((c) => c.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  boxView.focus((x0 + x1) / 2, (y0 + y1) / 2, 0, [x1 - x0 + S.pitch * 4, y1 - y0 + S.pitch * 5]);
}
function focusSpot() {
  const c = S.sel && (S.sel.placed || spots(S.sel)[S.spot]);
  if (c) boxView.focus(c.x, c.y, S.pitch * 13);
}
function select(p, zoom = false) {
  S.sel = p; S.spot = 0; S.oldMark = null; update();
  if (p) { if (zoom) piecesView.focus(p.cx, p.cy, Math.max(p.pitch * 4, 1)); focusSpots(); }
}
function selectMark(m) { S.sel = null; S.oldMark = m; update(); }
function setSpot(i) { S.spot = i; update(); focusSpot(); }
function step(d) {
  const open = S.pieces.filter((p) => !p.placed || p === S.sel), list = open.length > 1 ? open : S.pieces;
  if (!list.length) return;
  const i = list.indexOf(S.sel); select(list[i < 0 ? 0 : (i + d + list.length) % list.length], S.view === 'pieces' && !wide.matches);
}
function togglePlaced() {
  const p = S.sel;
  if (S.oldMark) { S.placed = S.placed.filter((m) => m !== S.oldMark); S.oldMark = null; }
  else if (p.placed) { S.placed = S.placed.filter((m) => m !== p.placed); p.placed = null; }
  else {
    const spot = spots(p)[S.spot]; p.placed = { x: spot.x, y: spot.y, shape: outlineOnBox(p, spot), spot };
    S.placed.push(p.placed);
  }
  savePlaced(); update();
}

/* ---------- box setup ---------- */

async function setBox(image, count, placed = []) {
  run++;
  Object.assign(S, { box: image, boxCanvas: toCanvas(image), count, placed, crop: null, pieces: [], photo: null, sel: null });
  boxView.set(S.boxCanvas); update();
  S.ready = Promise.all(pool.map((call) => call('reference', { image, count }))).then(([pitch]) => { S.pitch = pitch; });
  await S.ready;
}
function saveBox() {
  S.boxCanvas.toBlob((blob) => {
    db.do('readwrite', (s) => { s.put(S.placed, 'placed'); s.put(S.demo, 'demo'); s.put(S.count, 'count'); return s.put(blob, 'box'); }).catch(() => {});
  }, 'image/jpeg', 0.93);
}
const readCount = () => { const n = Math.round(+$('count').value); return n >= 20 && n <= 5000 ? n : 1000; };

$('add-box').onclick = () => guarded(async () => {
  const f = await pickFile(); if (!f) return;
  status('Opening photo…');
  const { canvas, image } = await readImage(f, 2400), w = image.width, h = image.height;
  S.crop = { image, canvas, quad: [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => ({ x, y })) }; // the whole photo until something is moved
  cropLabel(); update(); boxView.set(canvas, 32); status(''); // the margin keeps corners off the screen edge, where phones catch swipes
}, 'That photo could not be opened. Try a JPEG or PNG.');
$('crop-cancel').onclick = () => { S.crop = null; boxView.img = null; update(); };
$('crop-ok').onclick = () => guarded(async () => {
  const q = S.crop.quad;
  const convex = q.every((b, i) => { const a = q[(i + 3) % 4], c = q[(i + 1) % 4]; return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 100; });
  if (!convex) return status('The corners are crossed. Drag each one to its own corner.', 4000);
  status('Straightening the picture…');
  const image = await pool[0]('rectify', { image: S.crop.image, quad: q });
  S.demo = false; await setBox(image, readCount()); saveBox(); status(''); show('pieces');
}, 'The box picture could not be prepared.');
$('demo').onclick = () => guarded(async () => {
  status('Painting a demo puzzle…');
  const image = await pool[0]('demo', { part: 'box' });
  S.demo = true; await setBox(image, 1000); saveBox(); await demoPieces();
}, 'The demo could not be started.');
$('reset').onclick = () => {
  if (!confirm('Start a new puzzle? This removes the box picture and all placed marks.')) return;
  run++; Object.assign(S, { box: null, boxCanvas: null, crop: null, photo: null, pieces: [], placed: [], sel: null, oldMark: null, demo: false });
  boxView.img = piecesView.img = null; status('');
  db.do('readwrite', (s) => s.clear()).catch(() => {}); show('box');
};

/* ---------- pieces ---------- */

async function demoPieces() {
  status('Photographing demo pieces…');
  const image = await pool[0]('demo', { part: 'pieces', image: S.box, seed: Math.random() * 1e9 | 0 });
  show('pieces'); await usePhoto(image, toCanvas(image));
}
async function usePhoto(image, canvas) {
  run++; Object.assign(S, { photo: image, photoCanvas: canvas, pieces: [], sel: null, oldMark: null });
  $('sens').value = 0; $('adjust-bar').hidden = true; $('adjust').setAttribute('aria-expanded', false);
  piecesView.set(canvas); update(); await solve();
}

async function solve() {
  const mine = ++run;
  S.sel = null; status('Finding pieces…'); await paint(); await S.ready;
  // Marks made on this photo survive an "Adjust": carry them over by position.
  const before = S.pieces.filter((p) => p.placed);
  const { pieces, cutOff } = await pool[0]('find', { image: S.photo, sensitivity: 2 ** +$('sens').value });
  if (mine !== run) return;
  S.pieces = pieces;
  for (const p of pieces) p.placed = before.find((q) => Math.hypot(q.cx - p.cx, q.cy - p.cy) < p.pitch * 0.4)?.placed || null;
  update();
  if (!pieces.length) return status(cutOff ? 'The pieces touch the photo edge. Leave some space around them.' : 'No pieces found. Try “Adjust” or a more contrasting surface.', 6000);
  const todo = pieces.filter((p) => !p.placed), first = new Map();
  const pass = async (label, cal) => {
    let done = 0; status(`${label} 0/${todo.length}`);
    await eachInPool(todo, async (call, p) => {
      const occupied = S.placed.filter((m) => m !== p.placed).map(({ x, y }) => ({ x, y }));
      const r = await call('match', { piece: { cx: p.cx, cy: p.cy, x: p.x, y: p.y, pitch: p.pitch, patch: p.patch, mask: p.mask }, cal, occupied });
      if (mine !== run) return;
      if (!cal) first.set(p, r);
      if (!p.placed && !(p === S.sel && S.spot > 0)) p.result = r; // don't move a spot being looked at
      status(`${label} ${++done}/${todo.length}`); update();
    }, mine);
  };
  await pass('Matching', null);
  if (mine !== run) return;
  // Sure matches reveal how this photo's lighting differs from the box; correct and repeat.
  const { fitCalibration } = await import('./engine.js');
  const cal = fitCalibration([...first.values()].flatMap((r) => (r.pairs ? [r.pairs] : [])));
  if (cal) await pass('Adjusting for lighting', cal);
  if (mine !== run) return;
  status(cutOff ? `Done. Skipped ${cutOff} cut off at the edge.` : 'Done. Tap a piece.', 3500);
}

const choosePieces = () => guarded(async () => {
  const f = await pickFile(); if (!f) return;
  status('Opening photo…');
  const { canvas, image } = await readImage(f, 2000); await usePhoto(image, canvas);
}, 'That photo could not be read. Try another one.');
$('add-pieces').onclick = choosePieces;
$('new-pieces').onclick = () => (S.demo ? guarded(demoPieces, 'The demo could not be started.') : choosePieces());
$('demo-pieces').onclick = () => guarded(demoPieces, 'The demo could not be started.');
$('adjust').onclick = () => { const b = $('adjust-bar'); b.hidden = !b.hidden; $('adjust').setAttribute('aria-expanded', !b.hidden); };
$('sens').onchange = () => guarded(solve, 'Matching failed. Try the photo again.');

document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => show(b.dataset.tab); });
$('thumbs').onclick = () => { if (!wide.matches) show(S.view === 'box' ? 'pieces' : 'box'); };
$('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
$('placed').onclick = togglePlaced; $('close').onclick = () => select(null);
addEventListener('keydown', (e) => {
  if (e.target.matches?.('input') || S.crop) return;
  if (e.key === 'n') step(1); else if (e.key === 'p') step(-1); else if (e.key === 'Escape') select(null);
});

/* ---------- start ---------- */

S.view = 'box'; update();
guarded(async () => {
  const saved = await Promise.all(['box', 'count', 'placed', 'demo'].map((k) => db.do('readonly', (s) => s.get(k)))).catch(() => []);
  if (!saved[0] || S.box || S.crop) return;
  const { image } = await readImage(saved[0], 4000);
  S.demo = !!saved[3]; $('count').value = saved[1]; show('pieces'); await setBox(image, saved[1], saved[2] || []);
}, 'The saved puzzle could not be opened.');
if ('serviceWorker' in navigator && location.hostname !== 'localhost') navigator.serviceWorker.register('sw.js').catch(() => {});
