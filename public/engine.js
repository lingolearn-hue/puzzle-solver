// Puzzle matching engine. Pure functions, no DOM: runs in the page, in workers and in Node.
// Images are {width, height, data} with RGBA bytes (same shape as ImageData).

const COARSE = 9;   // pixels per piece in the exhaustive search
const FINE = 28;    // pixels per piece in the refinement
const PAD = 0.3;    // reference padding, in pieces (tolerates a slightly tight box crop)
const CH = [1, 1.3, 1.3]; // channel weights: lightness, red-green, yellow-blue

// Tuned with test/bench.mjs. Average colour gets little weight: lighting changes it far more
// than it changes texture, and too much weight made results clearly worse.
export const DEFAULTS = {
  meanL: 0.012, meanC: 0.04,       // weight of average colour before colour calibration
  meanLCal: 0.012, meanCCal: 0.04, // ... and after it
  noise: 10, sharp: 10,            // turns match costs into probabilities; lower noise = overconfident on plain pieces
  angles: 24, keep: 90, sparse: true,
};

/* ---------- small image helpers ---------- */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function opponent(r, g, b, out, i) {
  out[0][i] = CH[0] * (r + g + b) / 3;
  out[1][i] = CH[1] * (r - g) * 0.7;
  out[2][i] = CH[2] * ((r + g) / 2 - b) * 0.7;
}

// Area-averaging resample of an optional-mask image into opponent-colour planes + coverage.
function resample(img, w, h, mask) {
  const { width: W, height: H, data } = img;
  const ch = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
  const cov = new Float32Array(w * h);
  const sx = W / w, sy = H / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(H - 1, Math.floor(y * sy)), y1 = clamp(Math.ceil((y + 1) * sy), y0 + 1, H);
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(W - 1, Math.floor(x * sx)), x1 = clamp(Math.ceil((x + 1) * sx), x0 + 1, W);
      let r = 0, g = 0, b = 0, n = 0;
      for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
        const k = v * W + u;
        if (mask && !mask[k]) continue;
        r += data[k * 4]; g += data[k * 4 + 1]; b += data[k * 4 + 2]; n++;
      }
      const i = y * w + x;
      if (n) opponent(r / n, g / n, b / n, ch, i);
      cov[i] = n / ((y1 - y0) * (x1 - x0));
    }
  }
  return { w, h, ch, cov };
}

function padPlanes(p, pad) {
  const w = p.w + 2 * pad, h = p.h + 2 * pad;
  const ch = p.ch.map((src) => {
    const d = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
      d[y * w + x] = src[clamp(y - pad, 0, p.h - 1) * p.w + clamp(x - pad, 0, p.w - 1)];
    return d;
  });
  const rgb = new Float32Array(w * h * 3); // interleaved copy, much faster to scan
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = ch[c][i];
  return { w, h, ch, rgb, pad };
}

// Maps the unit square to a quad (corners tl,tr,br,bl). Returns f(u,v) -> [x,y].
export function homography([p0, p1, p2, p3]) {
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det, h = (dx1 * dy3 - dx3 * dy1) / det;
  const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + h * p3.y;
  return (u, v) => {
    const q = g * u + h * v + 1;
    return [(a * u + b * v + p0.x) / q, (d * u + e * v + p0.y) / q];
  };
}

export function rectify(img, quad, maxSide = 1800) {
  const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  let w = (len(quad[0], quad[1]) + len(quad[3], quad[2])) / 2;
  let h = (len(quad[1], quad[2]) + len(quad[0], quad[3])) / 2;
  const s = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(8, Math.round(w * s)); h = Math.max(8, Math.round(h * s));
  const f = homography(quad), data = new Uint8ClampedArray(w * h * 4), W = img.width, H = img.height;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [px, py] = f((x + 0.5) / w, (y + 0.5) / h);
    const fx = clamp(px - 0.5, 0, W - 1.001), fy = clamp(py - 0.5, 0, H - 1.001);
    const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0;
    const k = (y0 * W + x0) * 4, o = (y * w + x) * 4;
    const kr = k + (x0 + 1 < W ? 4 : 0), dn = y0 + 1 < H ? W * 4 : 0;
    for (let c = 0; c < 3; c++)
      data[o + c] = (img.data[k + c] * (1 - ax) + img.data[kr + c] * ax) * (1 - ay)
        + (img.data[k + dn + c] * (1 - ax) + img.data[kr + dn + c] * ax) * ay;
    data[o + 3] = 255;
  }
  return { width: w, height: h, data };
}

/* ---------- reference (box) ---------- */

export function prepareReference(img, count) {
  const pitch = Math.sqrt(img.width * img.height / count);
  const level = (px) => {
    const s = px / pitch;
    const p = resample(img, Math.round(img.width * s), Math.round(img.height * s));
    return padPlanes(p, Math.ceil(PAD * px));
  };
  return { width: img.width, height: img.height, pitch, coarse: level(COARSE), fine: level(FINE) };
}

/* ---------- finding pieces in a photo ---------- */

function morph(mask, w, h, r, grow) {
  // Square dilation (grow) or erosion of radius r using running counts.
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h), n = 2 * r + 1;
  const pass = (src, dst, len, lines, step, stride) => {
    for (let l = 0; l < lines; l++) {
      const o = l * stride; let sum = 0;
      for (let i = -r; i <= r; i++) sum += src[o + clamp(i, 0, len - 1) * step];
      for (let i = 0; i < len; i++) {
        dst[o + i * step] = grow ? (sum > 0 ? 1 : 0) : (sum === n ? 1 : 0);
        sum += src[o + clamp(i + r + 1, 0, len - 1) * step] - src[o + clamp(i - r, 0, len - 1) * step];
      }
    }
  };
  pass(mask, tmp, w, h, 1, w);
  pass(tmp, out, h, w, w, 1);
  return out;
}

function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    const d = A[i][i] || 1e-9;
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / d;
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let c = i + 1; c < n; c++) b[i] -= A[i][c] * b[c];
    b[i] /= A[i][i] || 1e-9;
  }
  return b;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

// 3x3 mean, against sensor noise.
function boxBlur({ width: w, height: h, data }) {
  const out = new Uint8ClampedArray(data);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let c = 0; c < 3; c++) {
    const k = (y * w + x) * 4 + c, s = w * 4;
    out[k] = (data[k - s - 4] + data[k - s] + data[k - s + 4] + data[k - 4] + data[k] + data[k + 4]
      + data[k + s - 4] + data[k + s] + data[k + s + 4]) / 9;
  }
  return out;
}

// Smooth background colour (quadratic surface), started from the photo border.
function backgroundModel(img) {
  const { width: w, height: h, data } = img, step = Math.max(2, Math.round(Math.max(w, h) / 160));
  const border = [[], [], []], pts = [];
  for (let y = step >> 1; y < h; y += step) for (let x = step >> 1; x < w; x += step) {
    const k = (y * w + x) * 4, p = [x / w - 0.5, y / h - 0.5, data[k], data[k + 1], data[k + 2]];
    pts.push(p);
    if (Math.abs(p[0]) > 0.47 || Math.abs(p[1]) > 0.47) for (let c = 0; c < 3; c++) border[c].push(p[2 + c]);
  }
  let coef = border.map((b) => [median(b), 0, 0, 0, 0, 0]);
  const basis = (x, y) => [1, x, y, x * x, y * y, x * y];
  const val = (c, b) => c[0] + c[1] * b[1] + c[2] * b[2] + c[3] * b[3] + c[4] * b[4] + c[5] * b[5];
  let noise = 5;
  for (const [n, tol] of [[1, 55], [3, 45], [6, 35], [6, 28], [6, 24]]) {
    const inl = [], ds = [];
    for (const p of pts) {
      const b = basis(p[0], p[1]);
      const d = Math.hypot(p[2] - val(coef[0], b), p[3] - val(coef[1], b), p[4] - val(coef[2], b));
      if (d < tol) { inl.push([p, b]); ds.push(d); }
    }
    if (inl.length < 30) break;
    noise = median(ds);
    coef = coef.map((_, c) => {
      const A = Array.from({ length: n }, () => new Array(n).fill(0)), v = new Array(n).fill(0);
      for (const [p, b] of inl) for (let i = 0; i < n; i++) {
        v[i] += b[i] * p[2 + c];
        for (let j = 0; j < n; j++) A[i][j] += b[i] * b[j];
      }
      for (let i = 1; i < n; i++) A[i][i] += 1e-3 * inl.length;
      return [...solve(A, v), 0, 0, 0, 0, 0].slice(0, 6);
    });
  }
  return { coef, noise };
}

function traceContour(mask, w, h, sx, sy) {
  // Moore boundary tracing from the topmost-leftmost pixel.
  const N = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x];
  const pts = []; let x = sx, y = sy, dir = 0;
  for (let guard = 0; guard < 4 * (w + h) * 8; guard++) {
    pts.push([x, y]);
    let moved = false;
    for (let i = 0; i < 8; i++) {
      const d = (dir + 6 + i) % 8;
      if (at(x + N[d][0], y + N[d][1])) { x += N[d][0]; y += N[d][1]; dir = d; moved = true; break; }
    }
    if (!moved || (x === sx && y === sy)) break;
  }
  const step = Math.max(1, Math.floor(pts.length / 90));
  return pts.filter((_, i) => i % step === 0);
}

// sensitivity: 1 = automatic; higher picks up pieces that look more like the table.
export function findPieces(img, sensitivity = 1) {
  const { width: w, height: h } = img, N = w * h;
  const { coef, noise } = backgroundModel(img);
  const data = boxBlur(img);
  const dist = new Float32Array(N);
  for (let y = 0; y < h; y++) {
    const v = y / h - 0.5;
    for (let x = 0; x < w; x++) {
      const u = x / w - 0.5, k = y * w + x, e = [0, 0, 0];
      let bl = 0;
      for (let c = 0; c < 3; c++) {
        const q = coef[c], b = q[0] + q[1] * u + q[2] * v + q[3] * u * u + q[4] * v * v + q[5] * u * v;
        e[c] = data[k * 4 + c] - b; bl += b / 3;
      }
      const dl = (e[0] + e[1] + e[2]) / 3;
      // A shadow scales the background towards black; discount that direction.
      let f = 0;
      if (dl < 0) f = clamp(-dl / Math.max(bl, 30), 0, 0.45) * 0.6;
      let s = 0;
      for (let c = 0; c < 3; c++) {
        const q = coef[c], b = q[0] + q[1] * u + q[2] * v + q[3] * u * u + q[4] * v * v + q[5] * u * v;
        const r = e[c] + f * b; s += r * r;
      }
      dist[k] = Math.sqrt(s);
    }
  }
  const hist = new Float64Array(200);
  for (let i = 0; i < N; i += 3) hist[Math.min(199, dist[i] | 0)]++;
  let tot = 0, sum = 0; hist.forEach((n, i) => { tot += n; sum += n * i; });
  let wb = 0, sb = 0, best = -1, otsu = 30;
  for (let t = 0; t < 200; t++) {
    wb += hist[t]; sb += t * hist[t];
    if (!wb || wb === tot) continue;
    const m = sb / wb - (sum - sb) / (tot - wb), v = wb * (tot - wb) * m * m;
    if (v > best) { best = v; otsu = t; }
  }
  const thr = Math.max(clamp(otsu * 0.3, 10, 20), noise * 1.6) / sensitivity;
  let mask = new Uint8Array(N);
  for (let i = 0; i < N; i++) mask[i] = dist[i] > thr ? 1 : 0;
  const r = Math.max(1, Math.round(Math.max(w, h) / 500));
  mask = morph(morph(mask, w, h, r, true), w, h, r, false);
  // Fill holes: anything not reachable from the border through background.
  const seen = new Uint8Array(N), stack = new Int32Array(N); let sp = 0;
  const push = (i) => { if (!seen[i] && !mask[i]) { seen[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const i = stack[--sp], x = i % w;
    if (x) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < N - w) push(i + w);
  }
  for (let i = 0; i < N; i++) if (!seen[i]) mask[i] = 1;
  const r2 = r;
  mask = morph(morph(mask, w, h, r2, false), w, h, r2, true);

  const label = new Int32Array(N), comps = [];
  for (let i = 0; i < N; i++) {
    if (!mask[i] || label[i]) continue;
    const id = comps.length + 1; let area = 0, cx = 0, cy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    label[i] = id; stack[sp++] = i;
    while (sp) {
      const j = stack[--sp], x = j % w, y = (j / w) | 0;
      area++; cx += x; cy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const go = (k) => { if (mask[k] && !label[k]) { label[k] = id; stack[sp++] = k; } };
      if (x) go(j - 1); if (x < w - 1) go(j + 1); if (y) go(j - w); if (y < h - 1) go(j + w);
    }
    comps.push({ id, first: i, area, cx: cx / area + 0.5, cy: cy / area + 0.5, x0, x1, y0, y1 });
  }
  const minArea = Math.max(250, N * 0.0004);
  let list = comps.filter((c) => c.area > minArea);
  const big = Math.max(0, ...list.map((c) => c.area));
  const typical = median(list.filter((c) => c.area > big * 0.12).map((c) => c.area));
  list = list.filter((c) => c.area > typical * 0.4);
  const inside = list.filter((c) => c.x0 > 0 && c.y0 > 0 && c.x1 < w - 1 && c.y1 < h - 1);
  const pitch = Math.sqrt(median(inside.filter((c) => c.area < typical * 1.7).map((c) => c.area)));
  // Reading order: rows of roughly one piece height.
  inside.sort((a, b) => a.cy - b.cy);
  const rows = [];
  for (const c of inside) {
    const row = rows[rows.length - 1];
    if (row && c.cy - row[0].cy < pitch * 0.7) row.push(c); else rows.push([c]);
  }
  const ordered = rows.flatMap((row) => row.sort((a, b) => a.cx - b.cx));
  const few = ordered.length < 4;
  const pieces = ordered.map((c, i) => {
    const bw = c.x1 - c.x0 + 3, bh = c.y1 - c.y0 + 3, m = new Uint8Array(bw * bh);
    const px = new Uint8ClampedArray(bw * bh * 4);
    for (let y = 1; y < bh - 1; y++) for (let x = 1; x < bw - 1; x++) {
      const k = (y + c.y0 - 1) * w + x + c.x0 - 1, o = y * bw + x;
      if (label[k] === c.id) m[o] = 1;
      for (let q = 0; q < 4; q++) px[o * 4 + q] = img.data[k * 4 + q];
    }
    const contour = traceContour(m, bw, bh, c.first % w - c.x0 + 1, 1)
      .map(([x, y]) => [x + c.x0 - 0.5, y + c.y0 - 0.5]);
    return {
      n: i + 1, cx: c.cx, cy: c.cy, area: c.area, x: c.x0 - 1, y: c.y0 - 1, contour,
      pitch: few ? Math.sqrt(c.area) : pitch,
      suspect: few ? null : c.area > typical * 1.7 ? 'merged' : c.area < typical * 0.65 ? 'partial' : null,
      patch: { width: bw, height: bh, data: px }, mask: m,
    };
  });
  return { pieces, cutOff: list.length - inside.length, pitch };
}

/* ---------- matching ---------- */

export function preparePiece(piece) {
  const { patch, pitch } = piece, r = Math.max(1, Math.round(pitch * 0.045));
  const mask = morph(piece.mask, patch.width, patch.height, r, false); // drop cut rim and shadow
  const level = (px) => {
    const s = px / pitch, w = Math.max(3, Math.round(patch.width * s)), h = Math.max(3, Math.round(patch.height * s));
    const p = resample(patch, w, h, mask);
    p.ox = (piece.cx - piece.x) * w / patch.width; p.oy = (piece.cy - piece.y) * h / patch.height;
    return p;
  };
  const coarse = level(COARSE), f = level(FINE);
  // Fine samples as a point list, coordinates in pieces relative to the centroid.
  const xs = [], ys = [], ps = [[], [], []];
  for (let y = 0; y < f.h; y++) for (let x = (y & 1); x < f.w; x += 2) {
    const i = y * f.w + x;
    if (f.cov[i] < 0.6) continue;
    xs.push((x + 0.5 - f.ox) / FINE); ys.push((y + 0.5 - f.oy) / FINE);
    for (let c = 0; c < 3; c++) ps[c].push(f.ch[c][i]);
  }
  return { coarse, xs: Float32Array.from(xs), ys: Float32Array.from(ys), ps: ps.map((p) => Float32Array.from(p)) };
}

// Colour calibration is a 3x4 matrix in opponent space: box = M * photo.
function applyCal(ps, cal) {
  if (!cal) return ps;
  const n = ps[0].length, out = [0, 1, 2].map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++)
    out[c][i] = cal[c][0] * ps[0][i] + cal[c][1] * ps[1][i] + cal[c][2] * ps[2][i] + cal[c][3];
  return out;
}

function centre(ps) {
  const n = ps[0].length, mean = [0, 0, 0]; let v = 0;
  const z = ps.map((p, c) => {
    let s = 0; for (let i = 0; i < n; i++) s += p[i];
    mean[c] = s / n;
    const q = new Float32Array(n);
    for (let i = 0; i < n; i++) { q[i] = p[i] - mean[c]; v += q[i] * q[i]; }
    return q;
  });
  return { z, mean, v: v / n };
}

// Texture residual with a limited contrast gain, plus weighted average-colour difference.
function costOf(varP, varR, cov, d0, d1, d2, wl, wc) {
  const g = varR > 1 ? clamp(cov / varR, 0.65, 1.5) : 1;
  return varP + g * g * varR - 2 * g * cov + wl * d0 * d0 + wc * (d1 * d1 + d2 * d2);
}

function coarseSearch(ref, prep, cal, o, wl, wc) {
  const { w: W, h: H, rgb: R } = ref.coarse, src = prep.coarse;
  const calCh = applyCal(src.ch, cal);
  const best = new Float32Array(W * H).fill(Infinity), bestA = new Uint8Array(W * H);
  const all = [];
  for (let a = 0; a < o.angles; a++) {
    const th = a / o.angles * 2 * Math.PI, cs = Math.cos(th), sn = Math.sin(th);
    const off = [], ps = [[], [], []]; let mx0 = 0, mx1 = 0, my0 = 0, my1 = 0;
    for (let y = -9; y <= 9; y++) for (let x = -9; x <= 9; x++) {
      const fx = cs * x + sn * y + src.ox - 0.5, fy = -sn * x + cs * y + src.oy - 0.5;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 >= src.w - 1 || y0 >= src.h - 1) continue;
      const ax = fx - x0, ay = fy - y0, i = y0 * src.w + x0;
      const ws = [(1 - ax) * (1 - ay), ax * (1 - ay), (1 - ax) * ay, ax * ay], is = [i, i + 1, i + src.w, i + src.w + 1];
      let cov = 0; const v = [0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const q = ws[k] * src.cov[is[k]]; cov += q;
        for (let c = 0; c < 3; c++) v[c] += q * calCh[c][is[k]];
      }
      if (cov < 0.6 || (o.sparse && ((x + y) & 1))) continue;
      off.push(3 * (y * W + x)); for (let c = 0; c < 3; c++) ps[c].push(v[c] / cov);
      mx0 = Math.min(mx0, x); mx1 = Math.max(mx1, x); my0 = Math.min(my0, y); my1 = Math.max(my1, y);
    }
    const n = off.length;
    if (n < 8) continue;
    const { z, mean, v: varP } = centre(ps), O = Int32Array.from(off), [z0, z1, z2] = z;
    for (let y = -my0; y < H - my1; y++) for (let x = -mx0; x < W - mx1; x++) {
      const p = y * W + x;
      let s0 = 0, s1 = 0, s2 = 0, sq = 0, cr = 0;
      for (let i = 0; i < n; i++) {
        const k = 3 * p + O[i], a0 = R[k], a1 = R[k + 1], a2 = R[k + 2];
        s0 += a0; s1 += a1; s2 += a2;
        sq += a0 * a0 + a1 * a1 + a2 * a2;
        cr += a0 * z0[i] + a1 * z1[i] + a2 * z2[i];
      }
      s0 /= n; s1 /= n; s2 /= n;
      const c = costOf(varP, sq / n - s0 * s0 - s1 * s1 - s2 * s2, cr / n, s0 - mean[0], s1 - mean[1], s2 - mean[2], wl, wc);
      if (c < best[p]) { best[p] = c; bestA[p] = a; }
    }
  }
  // Local minima over position; angles compete within a position.
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const p = y * W + x, c = best[p];
    if (c === Infinity) continue;
    if (c <= best[p - 1] && c <= best[p + 1] && c <= best[p - W] && c <= best[p + W]
      && c <= best[p - W - 1] && c <= best[p + W + 1] && c <= best[p - W + 1] && c <= best[p + W - 1])
      all.push({ c, x: (x + 0.5 - ref.coarse.pad) / COARSE, y: (y + 0.5 - ref.coarse.pad) / COARSE, a: bestA[p] / o.angles * 2 * Math.PI });
  }
  return all.sort((p, q) => p.c - q.c).slice(0, o.keep);
}

function fineCost(ref, prep, cen, x, y, a, s, wl, wc) {
  const { w: W, h: H, ch: [R0, R1, R2], pad } = ref.fine, { xs, ys } = prep, n = xs.length;
  const [z0, z1, z2] = cen.z, cs = Math.cos(a) * s * FINE, sn = Math.sin(a) * s * FINE;
  const bx = x * FINE + pad - 0.5, by = y * FINE + pad - 0.5;
  let s0 = 0, s1 = 0, s2 = 0, sq = 0, cr = 0;
  for (let i = 0; i < n; i++) {
    const fx = clamp(bx + cs * xs[i] - sn * ys[i], 0, W - 1.01), fy = clamp(by + sn * xs[i] + cs * ys[i], 0, H - 1.01);
    const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0, k = y0 * W + x0;
    const w0 = (1 - ax) * (1 - ay), w1 = ax * (1 - ay), w2 = (1 - ax) * ay, w3 = ax * ay;
    const a0 = w0 * R0[k] + w1 * R0[k + 1] + w2 * R0[k + W] + w3 * R0[k + W + 1];
    const a1 = w0 * R1[k] + w1 * R1[k + 1] + w2 * R1[k + W] + w3 * R1[k + W + 1];
    const a2 = w0 * R2[k] + w1 * R2[k + 1] + w2 * R2[k + W] + w3 * R2[k + W + 1];
    s0 += a0; s1 += a1; s2 += a2;
    sq += a0 * a0 + a1 * a1 + a2 * a2;
    cr += a0 * z0[i] + a1 * z1[i] + a2 * z2[i];
  }
  s0 /= n; s1 /= n; s2 /= n;
  return costOf(cen.v, sq / n - s0 * s0 - s1 * s1 - s2 * s2, cr / n, s0 - cen.mean[0], s1 - cen.mean[1], s2 - cen.mean[2], wl, wc);
}

function refine(ref, prep, cen, cand, wl, wc) {
  let { x, y, a } = cand, s = 1, c = fineCost(ref, prep, cen, x, y, a, s, wl, wc);
  let dp = 0.09, da = 0.12, ds = 0.05;
  for (let round = 0; round < 5; round++) {
    for (let rep = 0; rep < 3; rep++) {
      const before = c;
      for (const [ux, uy, ua, us] of [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]) for (const g of [1, -1]) {
        const nx = x + g * ux * dp, ny = y + g * uy * dp, na = a + g * ua * da, ns = s + g * us * ds;
        if (ns < 0.85 || ns > 1.17) continue;
        const nc = fineCost(ref, prep, cen, nx, ny, na, ns, wl, wc);
        if (nc < c) { c = nc; x = nx; y = ny; a = na; s = ns; break; }
      }
      if (c === before) break;
    }
    dp /= 2; da /= 2; ds /= 2;
  }
  return { x, y, a, s, c };
}

// Finds where a piece goes. Positions are in pixels of the reference image; angle is the
// clockwise turn (radians) that brings the photographed piece upright on the box.
export function matchPiece(ref, prep, { cal = null, occupied = [], options = {} } = {}) {
  const o = { ...DEFAULTS, ...options };
  const wl = cal ? o.meanLCal : o.meanL, wc = cal ? o.meanCCal : o.meanC;
  if (prep.xs.length < 20) return { confidence: 0, candidates: [] };
  const cen = centre(applyCal(prep.ps, cal));
  const nx = ref.width / ref.pitch, ny = ref.height / ref.pitch;
  let res = coarseSearch(ref, prep, cal, o, wl, wc).map((c) => refine(ref, prep, cen, c, wl, wc));
  res = res.filter((r) => r.x > 0.1 && r.y > 0.1 && r.x < nx - 0.1 && r.y < ny - 0.1
    && !occupied.some((q) => Math.hypot(q.x / ref.pitch - r.x, q.y / ref.pitch - r.y) < 0.4));
  res.sort((p, q) => p.c - q.c);
  const uniq = [];
  for (const r of res) if (!uniq.some((u) => Math.hypot(u.x - r.x, u.y - r.y) < 0.6)) uniq.push(r);
  if (!uniq.length) return { confidence: 0, candidates: [] };
  const c0 = uniq[0].c + o.noise;
  let sum = 0;
  for (const u of uniq) sum += (u.p = Math.pow((u.c + o.noise) / c0, -o.sharp));
  const candidates = uniq.slice(0, 40).map((u) => ({
    x: u.x * ref.pitch, y: u.y * ref.pitch, angle: Math.atan2(Math.sin(u.a), Math.cos(u.a)), scale: u.s, p: u.p / sum, cost: u.c,
  }));
  return { confidence: candidates[0].p, candidates };
}

/* ---------- colour calibration from confident matches ---------- */

// Photo/box colour pairs for one match, for fitCalibration.
export function colourPairs(ref, prep, cand) {
  const { w: W, h: H, ch, pad } = ref.fine, out = [];
  const cs = Math.cos(cand.angle) * cand.scale * FINE, sn = Math.sin(cand.angle) * cand.scale * FINE;
  for (let i = 0; i < prep.xs.length; i += 3) {
    const X = clamp(Math.floor(cand.x / ref.pitch * FINE + pad + cs * prep.xs[i] - sn * prep.ys[i]), 0, W - 1);
    const Y = clamp(Math.floor(cand.y / ref.pitch * FINE + pad + sn * prep.xs[i] + cs * prep.ys[i]), 0, H - 1);
    const k = Y * W + X;
    out.push([prep.ps[0][i], prep.ps[1][i], prep.ps[2][i], ch[0][k], ch[1][k], ch[2][k]]);
  }
  return out;
}

export function fitCalibration(pairsPerPiece) {
  let use = pairsPerPiece, cal = null;
  for (let round = 0; round < 4; round++) {
    if (use.length < 3) return null;
    cal = fitOnce(use);
    // A wrong match shows up as a piece the common correction cannot explain.
    const err = pairsPerPiece.map((ps) => {
      const m = [0, 0, 0];
      for (const p of ps) for (let c = 0; c < 3; c++)
        m[c] += (cal[c][0] * p[0] + cal[c][1] * p[1] + cal[c][2] * p[2] + cal[c][3] - p[3 + c]) / ps.length;
      return Math.hypot(...m);
    });
    const tol = Math.max(8, 2 * median(err));
    use = pairsPerPiece.filter((_, i) => err[i] <= tol);
  }
  return cal;
}

function fitOnce(pairsPerPiece) {
  const pts = pairsPerPiece.flat(), n = pts.length, cal = [];
  for (let c = 0; c < 3; c++) {
    // Ridge regression pulled towards "no change"; the lightness channel is centred on 128.
    const A = Array.from({ length: 4 }, () => [0, 0, 0, 0]), v = [0, 0, 0, 0];
    for (const p of pts) {
      const f = [p[0] - 128, p[1], p[2], 1], y = p[3 + c] - p[c];
      for (let i = 0; i < 4; i++) { v[i] += f[i] * y; for (let j = 0; j < 4; j++) A[i][j] += f[i] * f[j]; }
    }
    for (let i = 0; i < 3; i++) A[i][i] += n * 150;
    A[3][3] += n * 0.1;
    const m = solve(A, v); m[3] -= 128 * m[0]; m[c] += 1;
    cal.push(m);
  }
  return cal;
}

export const levelOf = (confidence) => (confidence >= 0.85 ? 'high' : confidence >= 0.3 ? 'medium' : 'low');
