# Canvas Study

A LearnHarness Core plugin for integrating Canvas LMS courses, deadlines, and study materials into LearnHarness.

## Core plugin and requirements

Enable **Canvas Study** in **Settings → Core plugins**. Its code ships and updates with the app; writable plugin files live under `<learning data>/core-plugin-data/canvas-study/`.

`canvas-study` is a reserved Core ID, even when disabled or missing. Do not install a built copy into a Community `plugins/canvas-study/` folder.

## Development

In a LearnHarness source checkout, run:

```sh
npm run sdk
npm ci
npm run typecheck
npm test
npm run build
```

The build writes directly to `dist/`, containing `manifest.json`, `main.js`, `backend.cjs`, `styles.css`, `README.md`, `LICENSE`, and `THIRD-PARTY-LICENSES.txt`.
