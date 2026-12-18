---
paths:
  - 'modules/hero-*.js'
  - 'modules/wasm/**'
  - 'assembly/**'
  - 'asconfig.json'
  - 'index.html'
  - 'work/index.html'
---

# The hero: shared flow field, WASM core, touch, look, worker thread, GPU experiment

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

- **Shared hero (lab experiment `hero-shared`)**: everyone with it on bends the same flow field. `modules/hero-share.js` rides
  the presence socket the page already holds (`onPresenceMessage`, `onPresenceOpen` and `sendPresence` in `modules/edge.js`,
  so "N here now" still counts a page once): it sends `share` to opt in, then `g <x> <y>` (a pointer position over the hero,
  0 to 255 each) at most every 150 ms, only while at least two pages have opted in, only over the hero, only in a visible
  tab. `worker/presence.js` relays a gust to the other opted-in pages and stores nothing (the opt-in is the socket's
  attachment, which survives hibernation; the last-gust time is in memory only). Limits, because each incoming message wakes
  the billed object: 25 pages take part (`MAX_SHARING`, the next gets `{share:false}`), a gust within 100 ms of the last is
  dropped, anything else a page sends is closed with 1008 as before. A remote gust calls the hero's `nudge()`, the same input
  as a local pointer at 0.7 strength, so the WASM and GPU sims are unchanged. Known and accepted: one address can fill the 25
  seats (the object keeps no address), which only denies the experiment to others, never the count. Also accepted (#483):
  one address can fill all 500 presence seats (`MAX_SOCKETS`) in about 25 minutes, since `PRESENCE_LIMITER` counts per
  minute. The effect is a wrong "N here now" and a 503 for presence only; the page works without it, and a per-address
  cap would mean keeping a hashed address per socket, against "stores nothing about who joined".
- **WASM hero core** (`assembly/hero-sim.ts`): under 2,000 particles (the default density gives about a thousand)
  each particle samples the domain-warped noise itself. From 2,000 up the flow is sampled on a (cos, sin) grid of
  64 cells across the short side, a sixteenth of its rows refreshed per step, and particles read it bilinearly: 3x
  faster at 3,000 particles and 6 to 9x at 50,000 to 150,000, about 1.3° mean direction error. Particle and grid
  loops use raw `load`/`store` on `dataStart`: an indexed typed-array access compiles to a call that Binaryen
  inlines only while the function stays small, and losing it halved the speed-up.
- **Hero on touch screens** (`modules/wasm/hero-sim.js`): a press on the hero (not on a link or button) splashes the
  field outward (`setBurst`, also a mouse click), and a drag pulls it along under the finger through `touchmove`,
  which iOS keeps sending while it scrolls, unlike pointer events. Touch screens also get 1,600 particles at
  least, 1.5 CSS px lines, longer trails, canvas opacity 0.85 and a respawn of 1 particle in 250 a frame
  (`setRespawn`); without it the particles drain into the field's sinks and a phone shows a few faint strands.
  Desktop keeps respawn 0, the field it always drew.
- **Hero look** (`modules/wasm/hero-sim.js`): density 0.00225 a device pixel (about 11,600 particles on a 1440-wide
  desktop hero, cap 30,000; touch screens at least 3,200), with stroke alpha scaled by `sqrt(reference / count)`
  (reference 4,000, or 1,600 on touch) so more particles read finer, not brighter. Segments that move more than
  1.5x or 3x a flow step (a splash, a drag, a gust) are drawn lighter on dark and deeper on light (`speedColour`).
  Scrolling throws a gust (`setWind`, `GUST_PER_PIXEL`, capped at `MAX_GUST_STEPS`): the particles lag the page,
  each by its own share. Main-thread cost measured at 0.4 ms a frame on desktop, 0.2–0.3 ms on a phone.
- **Hero thread** (`modules/wasm/hero-sim.js` host, `hero-field.js` engine, `hero-worker.js`): where a module worker
  reports `requestAnimationFrame`, a 2D `OffscreenCanvas` and WebAssembly, the host transfers the canvas and the
  field (step, watchdog, drawing) runs in the worker; the page only forwards input, size, theme and visibility by
  `postMessage`. The canvas is transferred only after that answer, so any other browser keeps a 2D canvas and runs
  the same engine on the page. `stats().thread` says which (`worker` | `main`); stats from the worker are a copy
  refreshed about once a second. A transferred canvas can't be asked for a context (the GPU fallback e2e treats
  `thread: 'worker'` as proof no WebGPU context was taken) and doesn't report its bitmap size (use `stats().width`).
  Measured in headless Chromium: page main-thread task time 655 → 32 ms a second on desktop, 269 → 34 on a phone.
- **GPU hero (experiment)**: `/?hero=gpu` runs the hero's flow field on the GPU (`modules/hero-gpu.js`, WebGPU: the
  `assembly/hero-sim.ts` step ported to a WGSL compute shader, a trail texture that fades, one line-list draw). It is off unless
  asked for (the default page never loads it; `tests/e2e/hero-gpu.spec.js` checks), and `&particles=60000` sets the count (800 to
  1,000,000; the default density gives about a thousand). It resolves null **before touching the canvas** when there is no adapter
  or a shader fails, so `main.js` falls back to the WASM field on the same canvas: a canvas keeps its first context type, so
  once the WebGPU context is taken there is no way back to 2D (the context is created last). Stroke opacity falls with
  `sqrt(2500 / count)` because additive strokes at tens of thousands of particles saturate to white through the headline.
  `appState.managers.heroCanvas.stats()` reads `{ kind, particles, fps, frameMs }` in the console. Its e2e runs Chromium with the
  WebGPU flags (real Metal adapter on a Mac) and skips where there is no adapter, as in CI. Numbers and the decision not to make
  it the default are in the decision log of the roadmap archive (`docs/ROADMAP-archive.md`, 14.6).
