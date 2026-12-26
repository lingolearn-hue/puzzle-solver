import * as E from './engine.js';

let ref = null;

const jobs = {
  rectify: ({ image, quad }) => E.rectify(image, quad),
  find: ({ image, sensitivity }) => E.findPieces(image, sensitivity),
  reference: ({ image, count }) => { ref = E.prepareReference(image, count); return ref.pitch; },
  match: ({ piece, cal, occupied }) => {
    const prep = E.preparePiece(piece), result = E.matchPiece(ref, prep, { cal, occupied });
    if (!cal && result.confidence > 0.85) result.pairs = E.colourPairs(ref, prep, result.candidates[0]);
    return result;
  },
  demo: async ({ part, image, seed }) => {
    const [{ paintDemo }, { photograph }] = await Promise.all([import('./demo.js'), import('./synth.js')]);
    if (part === 'box') return paintDemo(1600, 1000);
    return photograph(image, {
      count: 20, size: 130, seed, cast: [1.03, 0.96, 0.86], shade: 0.15, noise: 3, blur: 1, table: [52, 74, 110], shadow: 0.35,
    }).image;
  },
};

self.onmessage = async ({ data: { id, type, args } }) => {
  try { self.postMessage({ id, result: await jobs[type](args) }); }
  catch (e) { self.postMessage({ id, error: String(e?.message || e) }); }
};
