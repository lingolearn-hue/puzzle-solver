# Piece Finder

Photograph the puzzle box and some loose pieces; the app shows where each piece probably goes and how to turn it. Runs in the browser on phones and computers. Photos are processed on the device.

    npm start        # serves the app and prints the address for your phone (same Wi-Fi)
    npm test         # needs no dependencies
    npm run bench    # accuracy on synthetic pieces; needs `npm install` and .jpg photos in test/images

The app has no build step and no runtime dependencies. Everything in `public/` can be put on any static host (HTTPS is needed for installing it to the home screen and for offline use).

- `engine.js`: outlining pieces, matching, confidence, color calibration
- `worker.js`: runs the engine in parallel off the main thread
- `app.js`, `viewer.js`: interface, zoom and pan
- `synth.js`, `demo.js`: synthetic pieces with known answers, demo picture

## Publishing

Every push to `main` runs the tests and publishes `public/` to GitHub Pages (`.github/workflows/pages.yml`). Once per repository: Settings → Pages → Source → "GitHub Actions".
