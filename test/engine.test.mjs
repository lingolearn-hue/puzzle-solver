import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../public/engine.js';
import { photograph } from '../public/synth.js';
import { paintDemo } from '../public/demo.js';

const art = paintDemo(1600, 1000), ref = E.prepareReference(art, 1000);
const near = (truth, p) => truth.find((t) => Math.hypot(t.x - p.cx, t.y - p.cy) < p.pitch * 0.4);
const right = (c, t) => c && Math.hypot(c.x - t.px, c.y - t.py) < ref.pitch * 0.6 && Math.cos(c.angle - t.angle) > 0.9;

test('finds and places pieces in a normal photo', () => {
  const { image, truth } = photograph(art, { count: 20, seed: 5, size: 130, table: [52, 74, 110], cast: [1.03, 0.96, 0.86], shade: 0.15, noise: 3, blur: 1, shadow: 0.35 });
  const { pieces } = E.findPieces(image);
  assert.equal(pieces.length, 20);
  let sure = 0;
  for (const p of pieces) {
    const t = near(truth, p), r = E.matchPiece(ref, E.preparePiece(p)), good = right(r.candidates[0], t);
    // The demo's upper part is mostly plain sky and snow; the lake and meadow have detail.
    if (t.row >= 13) assert.ok(good, `piece ${p.n} has detail but was misplaced`);
    if (E.levelOf(r.confidence) === 'high') { sure++; assert.ok(good, `piece ${p.n} is confidently wrong`); }
  }
  assert.ok(sure >= 8, `only ${sure} sure`);
});

test('a single close-up piece', () => {
  let ok = 0;
  for (const seed of [2, 3, 4, 5, 6, 8]) {
    const { image, truth } = photograph(art, { count: 1, seed, size: 500, table: [52, 74, 110], noise: 3, shadow: 0.3 });
    const { pieces } = E.findPieces(image);
    assert.equal(pieces.length, 1);
    if (right(E.matchPiece(ref, E.preparePiece(pieces[0])).candidates[0], truth[0])) ok++;
  }
  assert.ok(ok >= 4, `${ok} of 6`);
});

test('occupied spots are not suggested', () => {
  const { image } = photograph(art, { count: 4, seed: 9, size: 130, table: [52, 74, 110] });
  const prep = E.preparePiece(E.findPieces(image).pieces[0]), spot = E.matchPiece(ref, prep).candidates[0];
  const again = E.matchPiece(ref, prep, { occupied: [spot] }).candidates;
  assert.ok(again.every((c) => Math.hypot(c.x - spot.x, c.y - spot.y) >= ref.pitch * 0.4));
});

test('rectify maps the marked corners to the picture corners', () => {
  const quad = [{ x: 100, y: 80 }, { x: 900, y: 140 }, { x: 860, y: 700 }, { x: 60, y: 640 }], f = E.homography(quad);
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => { const [x, y] = f(u, v); assert.ok(Math.hypot(x - quad[i].x, y - quad[i].y) < 1e-6); });
  const out = E.rectify(art, quad); assert.ok(out.width > out.height);
});

test('an empty table gives no pieces', () => {
  const data = new Uint8ClampedArray(400 * 300 * 4).map((_, i) => (i % 4 === 3 ? 255 : 120 + (i * 7919 % 7)));
  assert.equal(E.findPieces({ width: 400, height: 300, data }).pieces.length, 0);
});
