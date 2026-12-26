// Accuracy benchmark on synthetic pieces cut from the photos in test/images (any .jpg works).
import { availableParallelism } from 'node:os';
import { readdirSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import * as E from '../public/engine.js';
import { photograph } from '../public/synth.js';

export const CONDITIONS = {
  clean: {},
  indoor: { cast: [1.04, 0.95, 0.8], shade: 0.2, noise: 4, blur: 1, gamma: 1.1, table: [40, 140, 140], shadow: 0.35 },
  harsh: { cast: [1.0, 0.86, 0.64], shade: 0.4, noise: 9, blur: 3, gamma: 1.3, shadow: 0.5 },
};

export async function load(file, { box = false } = {}) {
  let s = sharp(file);
  // The box print differs from the puzzle print: smaller, more contrast, more saturated, JPEG.
  if (box) s = sharp(await s.resize(1300).modulate({ saturation: 1.15, brightness: 0.97 }).linear(1.08, -8).jpeg({ quality: 80 }).toBuffer());
  const { data, info } = await s.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
}

// One shared first pass, then one calibrated pass per option set.
export function solveAll(ref, pieces, variants) {
  const preps = pieces.map(E.preparePiece);
  const t = performance.now();
  const first = preps.map((p) => E.matchPiece(ref, p, { options: variants[0] }));
  const ms = (performance.now() - t) / pieces.length;
  const pairs = first.flatMap((r, i) => (r.confidence > 0.85 ? [E.colourPairs(ref, preps[i], r.candidates[0])] : []));
  const cal = E.fitCalibration(pairs);
  return { first, runs: variants.map((options) => (cal ? preps.map((p) => E.matchPiece(ref, p, { cal, options })) : first)), ms };
}

if (!isMainThread) {
  const { file, cond, variants, seed } = workerData;
  const puzzle = await load(file), box = await load(file, { box: true }), ref = E.prepareReference(box, 1000);
  const { image, truth } = photograph(puzzle, { count: 16, seed, ...CONDITIONS[cond] });
  const found = E.findPieces(image), { first, runs, ms } = solveAll(ref, found.pieces, variants);
  const k = box.width / puzzle.width;
  const area = (o) => Math.abs(o.reduce((a, [x, y], i) => { const [u, v] = o[(i + 1) % o.length]; return a + x * v - u * y; }, 0)) / 2;
  const whole = truth.filter((t) => found.pieces.some((p) => Math.hypot(t.x - p.cx, t.y - p.cy) < 45 && Math.abs(p.area / area(t.outline) - 1.02) < 0.12)).length;
  const judge = (rs) => rs.map((r, i) => {
    const p = found.pieces[i], t = truth.find((q) => Math.hypot(q.x - p.cx, q.y - p.cy) < 45);
    const rank = t ? r.candidates.findIndex((c) => Math.hypot(c.x - t.px * k, c.y - t.py * k) < ref.pitch * 0.6
      && Math.cos(c.angle - t.angle) > 0.9) : -1;
    return { conf: r.confidence, rank, costs: r.candidates.map((c) => c.cost) };
  });
  parentPort.postMessage({ file, cond, found: whole, total: truth.length, ms, first: judge(first), runs: runs.map(judge) });
} else if (process.argv[1].endsWith('bench.mjs')) {
  // node test/bench.mjs '[{"meanLCal":0.1},{"meanLCal":0.3}]' compares settings.
  const variants = JSON.parse(process.argv[2] || '[{}]'), dir = new URL('./images/', import.meta.url).pathname;
  const jobs = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.jpg'))) for (const cond of Object.keys(CONDITIONS)) jobs.push({ file: dir + f, cond, variants, seed: +(process.env.SEED || 7) });
  const out = [];
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, async () => {
    for (let j; (j = jobs.shift());) out.push(await new Promise((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: j }); w.on('message', ok); w.on('error', no); }));
  }));
  const pct = (a, f) => (a.length ? Math.round(100 * a.filter(f).length / a.length) + '%' : '-').padStart(5);
  variants.forEach((v, vi) => {
  console.log('\n' + JSON.stringify(v));
  console.log('condition  whole   top1  top5 | before calibration top1 | ms/piece');
  for (const cond of Object.keys(CONDITIONS)) {
    const o = out.filter((x) => x.cond === cond), s = o.flatMap((x) => x.runs[vi]), f = o.flatMap((x) => x.first);
    console.log(cond.padEnd(9), `${o.reduce((a, x) => a + x.found, 0)}/${o.reduce((a, x) => a + x.total, 0)}`, pct(s, (r) => r.rank === 0), pct(s, (r) => r.rank >= 0 && r.rank < 5), '|', pct(f, (r) => r.rank === 0), '|', Math.round(o.reduce((a, x) => a + x.ms, 0) / o.length));
  }
  });
  if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(out));
  if (variants.length > 1) process.exit();
  console.log('\nper image (top1, all conditions)');
  for (const f of new Set(out.map((x) => x.file))) console.log(f.split('/').pop().padEnd(12), pct(out.filter((x) => x.file === f).flatMap((x) => x.runs[0]), (r) => r.rank === 0));
  console.log('\nstated confidence -> how often right');
  const all = out.flatMap((x) => x.runs[0]);
  for (const [a, b] of [[0, .1], [.1, .2], [.2, .35], [.35, .5], [.5, .7], [.7, .9], [.9, 1.01]]) { const g = all.filter((r) => r.conf >= a && r.conf < b); console.log(`${a}-${Math.min(b, 1)}`.padEnd(9), pct(g, (r) => r.rank === 0), `(${g.length})`); }
}
