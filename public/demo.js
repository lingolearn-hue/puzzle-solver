// Paints a landscape so the app can be tried without a puzzle at hand.
import { rng } from './synth.js';

export function paintDemo(W, H) {
  const rand = rng(42), G = 256, grid = Float32Array.from({ length: G * G }, rand);
  const noise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), a = x - xi, b = y - yi, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b);
    const g = (i, j) => grid[((j % G + G) % G) * G + (i % G + G) % G];
    return (g(xi, yi) * (1 - u) + g(xi + 1, yi) * u) * (1 - v) + (g(xi, yi + 1) * (1 - u) + g(xi + 1, yi + 1) * u) * v;
  };
  const fbm = (x, y, o = 5) => { let s = 0, a = 0.5; for (let i = 0; i < o; i++) { s += a * noise(x, y); x = x * 2 + 17; y = y * 2 + 9; a /= 2; } return s; };
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, t)));
  const data = new Uint8ClampedArray(W * H * 4), px = new Float32Array(W * H * 3);
  const put = (x, y, c) => { const o = (y * W + x) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; };
  for (let x = 0; x < W; x++) {
    const X = x / H, far = 0.40 - 0.24 * fbm(X * 2.2, 3) + 0.05, near = 0.5 - 0.1 * fbm(X * 3 + 40, 8), shore = 0.72 + 0.05 * fbm(X * 4, 70);
    for (let y = 0; y < H; y++) {
      const Y = y / H; let c;
      if (Y < far) {
        c = mix([64, 118, 186], [250, 206, 160], Y / 0.38);
        c = mix(c, [255, 246, 235], (fbm(X * 3, Y * 9 + 5) - 0.48) * 5);
        const d = Math.hypot(X - 1.18, Y - 0.13); c = mix(c, [255, 244, 190], (0.062 - d) * 90);
      } else if (Y < near) {
        const t = fbm(X * 11, Y * 16 + 20), snow = far + 0.05 + 0.07 * fbm(X * 9, 50) - Y;
        c = mix([74, 78, 104], [168, 146, 150], (t - 0.3) * 2.4); c = mix(c, [246, 246, 252], snow * 45);
      } else if (Y < 0.54) {
        c = mix([22, 62, 44], [92, 124, 58], (fbm(X * 45, Y * 60) - 0.25) * 2.2);
      } else if (Y < shore) {
        const t = fbm(X * 7, Y * 90); c = mix([24, 88, 118], [226, 178, 150], (t - 0.42) * 3.2 + (0.6 - Y) * 2);
      } else {
        c = mix([46, 92, 34], [150, 170, 62], (fbm(X * 30, Y * 34) - 0.25) * 2.2);
        const path = Math.abs(X - 0.75 - 0.35 * (Y - 0.72) * Math.sin(Y * 22)) - 0.02 - (Y - 0.72) * 0.16;
        c = mix(c, mix([150, 116, 82], [214, 184, 140], fbm(X * 50, Y * 50) * 1.4), -path * 160);
      }
      put(x, y, c);
    }
  }
  const rect = (x0, y0, w, h, f) => { for (let y = Math.max(0, y0 | 0); y < Math.min(H, y0 + h); y++) for (let x = Math.max(0, x0 | 0); x < Math.min(W, x0 + w); x++) { const c = f((x - x0) / w, (y - y0) / h); if (c) put(x, y, c); } };
  const walls = [[214, 84, 62], [240, 208, 120], [236, 232, 220], [96, 142, 172], [206, 128, 96], [150, 172, 130]], roofs = [[112, 48, 40], [74, 70, 82], [156, 84, 52]];
  for (let i = 0; i < 17; i++) { // village on the far shore
    const w = W * (0.032 + rand() * 0.022), h = H * (0.055 + rand() * 0.05), x = W * (0.03 + i * 0.056 + rand() * 0.012), y = H * 0.553 - h;
    const wall = walls[rand() * walls.length | 0], roof = roofs[rand() * roofs.length | 0], nx = 2 + (rand() * 2 | 0), ny = 2 + (rand() * 2 | 0);
    rect(x, y, w, h, (u, v) => { const a = u * nx % 1, b = v * ny % 1; return a > 0.3 && a < 0.72 && b > 0.28 && b < 0.75 ? (rand() < 0.02 ? [255, 236, 170] : [48, 54, 70]) : mix(wall, [40, 30, 30], u * 0.25); });
    rect(x - w * 0.08, y - h * 0.42, w * 1.16, h * 0.44, (u, v) => (Math.abs(u - 0.5) < 0.5 * v + 0.03 ? mix(roof, [230, 180, 150], (v * 9 % 1) * 0.25) : null));
  }
  for (const [bx, by, s, col] of [[0.3, 0.66, 1, [196, 46, 44]], [0.62, 0.63, 0.7, [36, 70, 140]], [0.85, 0.68, 1.1, [236, 236, 230]]]) {
    const w = W * 0.075 * s, h = H * 0.03 * s, x = W * bx, y = H * by;
    rect(x, y, w, h, (u, v) => (u > v * 0.18 && u < 1 - v * 0.22 ? (v < 0.22 ? [250, 246, 236] : col) : null));
    rect(x + w * 0.5, y - h * 3.6, w * 0.45, h * 3.4, (u, v) => (u < v ? [250, 240, 220] : null));
    rect(x + w * 0.47, y - h * 3.8, w * 0.025 + 1, h * 3.8, () => [80, 54, 40]);
  }
  const petals = [[232, 62, 74], [250, 196, 52], [246, 240, 248], [168, 92, 190], [244, 130, 60]];
  for (let i = 0; i < 1100; i++) { // meadow flowers, larger towards the viewer
    const y = H * (0.76 + 0.24 * Math.pow(rand(), 0.8)), x = rand() * W, r = 2 + (y / H - 0.74) * 34 * (0.6 + rand() * 0.6), c = petals[rand() * petals.length | 0], k = 5 + (rand() * 3 | 0), t0 = rand() * 6;
    rect(x - r, y - r, 2 * r, 2 * r, (u, v) => { const a = u * 2 - 1, b = v * 2 - 1, d = Math.hypot(a, b); return d < 0.26 ? [250, 214, 90] : d < 0.68 + 0.32 * Math.cos(k * Math.atan2(b, a) + t0) ? mix(c, [40, 20, 40], (1 - d) * 0.35) : null; });
  }
  for (let i = 0; i < W * H; i++) { for (let q = 0; q < 3; q++) data[i * 4 + q] = px[i * 3 + q]; data[i * 4 + 3] = 255; }
  return { width: W, height: H, data };
}
