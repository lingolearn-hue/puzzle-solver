// Synthetic puzzles with known answers: cuts an image into interlocking pieces and "photographs" some.

export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0; let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function cutPuzzle(width, height, cols, rows, rand) {
  const edge = () => ({ s: rand() < 0.5 ? 1 : -1, m: 0.5 + (rand() - 0.5) * 0.14, h: 0.17 + (rand() - 0.5) * 0.04, r: 0.105 + rand() * 0.025 });
  const H = Array.from({ length: rows + 1 }, () => Array.from({ length: cols }, edge));
  const V = Array.from({ length: rows }, () => Array.from({ length: cols + 1 }, edge));
  const line = (e, flat) => { // points along a unit edge, tab towards +y when s = 1
    if (flat) return [[0, 0], [1, 0]];
    const pts = [[0, 0]], a0 = Math.asin(0.065 / e.r);
    for (let i = 0; i <= 14; i++) {
      const a = -Math.PI / 2 - a0 - (2 * Math.PI - 2 * a0) * i / 14;
      pts.push([e.m + e.r * Math.cos(a), e.s * (e.h + e.r * Math.sin(a))]);
    }
    pts.push([1, 0]); return pts;
  };
  const cw = width / cols, ch = height / rows;
  return (c, r) => {
    const top = line(H[r][c], r === 0).map(([t, d]) => [t, d]);
    const right = line(V[r][c + 1], c === cols - 1).map(([t, d]) => [1 + d, t]);
    const bottom = line(H[r + 1][c], r === rows - 1).map(([t, d]) => [t, 1 + d]).reverse();
    const left = line(V[r][c], c === 0).map(([t, d]) => [d, t]).reverse();
    return [...top, ...right, ...bottom, ...left].map(([x, y]) => [(c + x) * cw, (r + y) * ch]);
  };
}

// Which points of a horizontal line at height y are inside the polygon, as sorted x crossings.
function crossings(poly, y) {
  const xs = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi);
  }
  return xs.sort((a, b) => a - b);
}
const within = (xs, x) => { let k = false; for (const c of xs) { if (c > x) break; k = !k; } return k; };

function sample(img, x, y, c) {
  const fx = Math.min(Math.max(x - 0.5, 0), img.width - 1.01), fy = Math.min(Math.max(y - 0.5, 0), img.height - 1.01);
  const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0, k = (y0 * img.width + x0) * 4 + c, d = img.data, s = img.width * 4;
  return (d[k] * (1 - ax) + d[k + 4] * ax) * (1 - ay) + (d[k + s] * (1 - ax) + d[k + s + 4] * ax) * ay;
}

const gauss = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

// Photograph random pieces on a table. Returns {image, truth:[{x,y (photo), px,py (puzzle), angle}]}.
export function photograph(img, { cols = 40, rows = 25, count = 20, size = 110, seed = 1, cast = [1, 1, 1], shade = 0, noise = 0, blur = 0, gamma = 1, table = [196, 190, 180], shadow = 0 } = {}) {
  const rand = rng(seed), shape = cutPuzzle(img.width, img.height, cols, rows, rand);
  const cw = img.width / cols, chh = img.height / rows, scale = size / Math.sqrt(cw * chh);
  const gx = Math.ceil(Math.sqrt(count * 1.3)), gy = Math.ceil(count / gx), cell = size * 1.95;
  const W = Math.round(gx * cell + size * 0.4), H = Math.round(gy * cell + size * 0.4);
  const buf = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) buf[i * 3 + c] = table[c];
  const used = new Set(), truth = [];
  for (let n = 0; n < count; n++) {
    let c, r; do { c = rand() * cols | 0; r = rand() * rows | 0; } while (used.has(r * cols + c)); used.add(r * cols + c);
    const poly = shape(c, r), px = (c + 0.5) * cw, py = (r + 0.5) * chh, t = rand() * 2 * Math.PI;
    const x0 = size * 0.2 + (n % gx + 0.5) * cell + (rand() - 0.5) * size * 0.2, y0 = size * 0.2 + ((n / gx | 0) + 0.5) * cell + (rand() - 0.5) * size * 0.2;
    // photo offset -> puzzle offset is a turn by `angle` (what the solver must find)
    const cs = Math.cos(t) / scale, sn = Math.sin(t) / scale, R = Math.ceil(size * 0.98);
    const hit = (X, Y) => { const dx = X - x0, dy = Y - y0; return [px + cs * dx - sn * dy, py + sn * dx + cs * dy]; };
    const sh = size * 0.035;
    const outline = poly.map(([u, v]) => { // puzzle -> photo
      const du = (u - px) * scale * scale, dv = (v - py) * scale * scale;
      return [x0 + cs * du + sn * dv, y0 - sn * du + cs * dv];
    });
    for (const layer of shadow ? ['shadow', 'piece'] : ['piece'])
      for (let Y = Math.max(0, Math.floor(y0 - R)); Y < Math.min(H, y0 + R); Y++) {
        const xa = Math.max(0, Math.floor(x0 - R)), xb = Math.min(W, x0 + R);
        if (layer === 'shadow') {
          const row = crossings(outline, Y + 0.5 - sh);
          for (let X = xa; X < xb; X++) if (within(row, X + 0.5 - sh)) for (let q = 0; q < 3; q++) buf[(Y * W + X) * 3 + q] *= 1 - shadow;
          continue;
        }
        const sub = [0.25, 0.75].map((ay) => [ay, crossings(outline, Y + ay)]);
        for (let X = xa; X < xb; X++) {
          const o = (Y * W + X) * 3, acc = [0, 0, 0]; let cov = 0;
          for (const [ay, row] of sub) for (const ax of [0.25, 0.75]) {
            if (!within(row, X + ax)) continue;
            const [u, v] = hit(X + ax, Y + ay);
            cov++; for (let q = 0; q < 3; q++) acc[q] += sample(img, u, v, q);
          }
          if (cov) for (let q = 0; q < 3; q++) buf[o + q] = buf[o + q] * (1 - cov / 4) + acc[q] / 4;
        }
      }
    truth.push({ x: x0, y: y0, px, py, angle: t, col: c, row: r, outline });
  }
  let out = buf;
  for (let pass = 0; pass < blur; pass++) {
    const b = new Float32Array(out.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let q = 0; q < 3; q++) {
      let s = 0, m = 0;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
        const X = x + u, Y = y + v; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        s += out[(Y * W + X) * 3 + q]; m++;
      }
      b[(y * W + x) * 3 + q] = s / m;
    }
    out = b;
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, light = 1 + shade * (x / W - 0.5) + shade * 0.6 * (y / H - 0.5);
    for (let q = 0; q < 3; q++) data[i * 4 + q] = 255 * Math.pow(Math.max(0, out[i * 3 + q]) / 255, gamma) * cast[q] * light + (noise ? gauss(rand) * noise : 0);
    data[i * 4 + 3] = 255;
  }
  return { image: { width: W, height: H, data }, truth };
}
