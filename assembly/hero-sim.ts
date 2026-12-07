// Hero particle flow-field simulation — AssemblyScript → WASM.
//
// Thousands of particles are advected through a domain-warped value-noise flow
// field, fully in WASM linear memory. JS reads the particle buffer each frame
// and draws it. This is the CPU-side numeric work that WASM does well and that
// JS struggles to keep at 60fps with high particle counts.
//
// Memory layout (Float32, contiguous):
//   [x0, y0, px0, py0,  x1, y1, px1, py1, ...]
// where (x, y) is the current position and (px, py) the previous position so JS
// can draw a motion-trail segment per particle.

const STRIDE: i32 = 4; // x, y, prevX, prevY

let particles: Float32Array = new Float32Array(0);
let count: i32 = 0;
let width: f32 = 0;
let height: f32 = 0;

// Pointer eased target (-1..1 range), set from JS.
let pointerX: f32 = 0;
let pointerY: f32 = 0;
let pointerStrength: f32 = 0;

// A splash (a tap or click) pushing particles out from a point (-1..1 range), set from JS each
// frame while it fades
let burstX: f32 = 0;
let burstY: f32 = 0;
let burstStrength: f32 = 0;

// A gust (from scrolling) in pixels per step, set from JS each frame while it dies down
let windX: f32 = 0;
let windY: f32 = 0;

// Chance per step that a particle starts again somewhere random. Without it the particles drain
// into the field's sinks over a few seconds and leave most of it empty; 0 keeps the original field.
let respawn: f32 = 0;

// Deterministic PRNG so the field is reproducible across reloads.
let seed: u32 = 0x9e3779b9;
function rnd(): f32 {
  seed ^= seed << 13;
  seed ^= seed >> 17;
  seed ^= seed << 5;
  return <f32>(seed & 0xffffff) / <f32>0xffffff;
}

// Where the noise field sits. 0, 0 is the field the site has always drawn; setSeed moves it.
let offsetX: f32 = 0;
let offsetY: f32 = 0;

// Scramble a seed into 32 well-spread bits. Must match `mix` in modules/utils/hero-seed.js.
function mix(value: u32): u32 {
  let h: u32 = value * 2654435761;
  h ^= h >> 15;
  h *= 2246822519;
  h ^= h >> 13;
  return h;
}

// ── Value noise (matches the spirit of the GLSL fbm in hero-canvas.js) ──────
function hash(x: f32, y: f32): f32 {
  let px: f32 = x * 123.34;
  let py: f32 = y * 456.21;
  px = px - Mathf.floor(px);
  py = py - Mathf.floor(py);
  const d: f32 = px * (px + 45.32) + py * (py + 45.32);
  let v: f32 = (px + d) * (py + d);
  v = v - Mathf.floor(v);
  return v;
}

function smooth(t: f32): f32 {
  return t * t * (3.0 - 2.0 * t);
}

function noise(x: f32, y: f32): f32 {
  const ix: f32 = Mathf.floor(x);
  const iy: f32 = Mathf.floor(y);
  const fx: f32 = x - ix;
  const fy: f32 = y - iy;
  const ux: f32 = smooth(fx);
  const uy: f32 = smooth(fy);
  const a: f32 = hash(ix, iy);
  const b: f32 = hash(ix + 1.0, iy);
  const c: f32 = hash(ix, iy + 1.0);
  const d: f32 = hash(ix + 1.0, iy + 1.0);
  const ab: f32 = a + (b - a) * ux;
  const cd: f32 = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

function fbm(x: f32, y: f32): f32 {
  let v: f32 = 0.0;
  let amp: f32 = 0.5;
  let px: f32 = x;
  let py: f32 = y;
  for (let i: i32 = 0; i < 4; i++) {
    v += amp * noise(px, py);
    px *= 2.0;
    py *= 2.0;
    amp *= 0.5;
  }
  return v;
}

// ── Flow grid ───────────────────────────────────────────────────────────────
//
// The flow angle costs three fbm calls (48 hashes) per sample. Instead of sampling at every
// particle, it is sampled on a grid and each particle reads its cell bilinearly, so a particle
// costs a few multiplies and the field's price no longer grows with the particle count. The grid
// stores (cos, sin) rather than the angle, which would tear where it wraps.

// Cells across the field's short side: about 12 px on a phone, finer than the noise's finest octave
const GRID_DIVISIONS: f32 = 64.0;
// The grid is refreshed a slice of rows per step, all of it every this many steps. The field moves
// by t * 0.08, so sixteen frames late is a shift of about 0.02 noise units: not visible.
const GRID_SLICES: i32 = 16;
// Refreshing a slice costs about as much as 600 particles on the exact path, so below this count
// (the site's default density gives about a thousand) every particle samples the noise itself
const GRID_MIN_PARTICLES: i32 = 2000;

let grid: Float32Array = new Float32Array(0); // [cos, sin] per node, row-major
let gridCols: i32 = 0;
let gridRows: i32 = 0;
let invCell: f32 = 1;
let cell: f32 = 1;
let gridCursor: i32 = 0;
let gridReady: bool = false;

/** The flow direction at a pixel, in radians (the field's original per-particle formula). */
function flowAngle(x: f32, y: f32, inv: f32, t: f32): f32 {
  const nx: f32 = x * inv * 2.2 + offsetX;
  const ny: f32 = y * inv * 2.2 + offsetY;
  const wx: f32 = fbm(nx + t, ny - t);
  const wy: f32 = fbm(nx + 5.2 - t, ny + 1.3 + t);
  return fbm(nx + 2.0 * wx, ny + 2.0 * wy) * 6.2831853 * 2.0;
}

/** Size the grid for the current field; it is allocated and filled on the next step that uses it. */
function buildGrid(): void {
  const shortSide: f32 = width < height ? width : height;
  cell = Mathf.max(shortSide / GRID_DIVISIONS, 1.0);
  invCell = 1.0 / cell;
  // One node past each far edge, so a particle at x < width always has a right-hand neighbour
  gridCols = <i32>Mathf.ceil(width * invCell) + 1;
  gridRows = <i32>Mathf.ceil(height * invCell) + 1;
  gridCursor = 0;
  gridReady = false;
}

function refreshRows(from: i32, to: i32, inv: f32, t: f32): void {
  for (let row: i32 = from; row < to; row++) {
    const y: f32 = <f32>row * cell;
    let at: usize = grid.dataStart + ((<usize>(row * gridCols)) << 3);
    for (let col: i32 = 0; col < gridCols; col++) {
      const angle: f32 = flowAngle(<f32>col * cell, y, inv, t);
      store<f32>(at, Mathf.cos(angle), 0);
      store<f32>(at, Mathf.sin(angle), 4);
      at += 8;
    }
  }
}

/** Bring the grid up to `t`: all of it on the first step after a resize, a slice after that. */
function refreshGrid(inv: f32, t: f32): void {
  if (!gridReady) {
    const size: i32 = gridCols * gridRows * 2;
    if (grid.length != size) grid = new Float32Array(size);
    refreshRows(0, gridRows, inv, t);
    gridReady = true;
    return;
  }
  const slice: i32 = (gridRows + GRID_SLICES - 1) / GRID_SLICES;
  const end: i32 = gridCursor + slice < gridRows ? gridCursor + slice : gridRows;
  refreshRows(gridCursor, end, inv, t);
  gridCursor = end >= gridRows ? 0 : end;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Pick the picture: seed 0 is the default field, any other moves the noise field and fixes where
 * the particles start. Call before `init`. Must match `seedLayout` in modules/utils/hero-seed.js.
 */
export function setSeed(value: u32): void {
  if (value == 0) {
    seed = 0x9e3779b9;
    offsetX = 0;
    offsetY = 0;
    return;
  }
  const first: u32 = mix(value);
  const second: u32 = mix(first);
  offsetX = (<f32>(first & 0xffff) / 65536.0) * 32.0;
  offsetY = (<f32>(second & 0xffff) / 65536.0) * 32.0;
  seed = second | 1;
}

/** The noise field's horizontal offset (for tests). */
export function seedOffsetX(): f32 {
  return offsetX;
}

/** The noise field's vertical offset (for tests). */
export function seedOffsetY(): f32 {
  return offsetY;
}

/** Allocate `n` particles for a `w` x `h` field and scatter them randomly. */
export function init(n: i32, w: f32, h: f32): void {
  count = n;
  width = w;
  height = h;
  particles = new Float32Array(n * STRIDE);
  for (let i: i32 = 0; i < n; i++) {
    const base: i32 = i * STRIDE;
    const x: f32 = rnd() * w;
    const y: f32 = rnd() * h;
    unchecked((particles[base + 0] = x));
    unchecked((particles[base + 1] = y));
    unchecked((particles[base + 2] = x));
    unchecked((particles[base + 3] = y));
  }
  buildGrid();
}

/** Resize the field bounds without reallocating existing particles. */
export function resize(w: f32, h: f32): void {
  width = w;
  height = h;
  buildGrid();
}

/** Nodes in the flow grid, or 0 while the particles sample the noise themselves (tests, stats). */
export function gridNodes(): i32 {
  return count >= GRID_MIN_PARTICLES ? gridCols * gridRows : 0;
}

/**
 * Push particles out from a point (range -1..1) at `strength` 0..1, strongest near it and fading
 * with distance. JS calls it every frame with a falling strength, so a tap splashes and settles.
 */
export function setBurst(bx: f32, by: f32, strength: f32): void {
  burstX = bx;
  burstY = by;
  burstStrength = strength;
}

/**
 * Blow the whole field by (x, y) pixels this step. Each particle takes its own share, between half
 * and one and a half, so a gust streaks the field instead of sliding it.
 */
export function setWind(x: f32, y: f32): void {
  windX = x;
  windY = y;
}

/** Set the chance per step (0..1) that a particle restarts at a random point. */
export function setRespawn(rate: f32): void {
  respawn = rate;
}

/** Update the eased pointer influence (range -1..1) and its strength 0..1. */
export function setPointer(px: f32, py: f32, strength: f32): void {
  pointerX = px;
  pointerY = py;
  pointerStrength = strength;
}

/**
 * Advance the simulation one step.
 * @param time   Seconds since start (animates the flow field).
 * @param speed  Per-step velocity scale in pixels.
 */
export function step(time: f32, speed: f32): void {
  const w: f32 = width;
  const h: f32 = height;
  if (w <= 0.0 || h <= 0.0 || count == 0) return;

  const inv: f32 = 1.0 / (w < h ? w : h);
  const t: f32 = time * 0.08;

  // Few particles (the default density): each samples the noise itself, the picture the site has
  // always drawn. Many: they read the flow grid.
  const useGrid: bool = count >= GRID_MIN_PARTICLES;
  if (useGrid) refreshGrid(inv, t);

  // Pointer in pixel space for radial attraction.
  const pcx: f32 = (pointerX * 0.5 + 0.5) * w;
  const pcy: f32 = (pointerY * 0.5 + 0.5) * h;
  const pull: f32 = pointerStrength * speed * 1.5;
  const bcx: f32 = (burstX * 0.5 + 0.5) * w;
  const bcy: f32 = (burstY * 0.5 + 0.5) * h;
  const push: f32 = burstStrength * speed * 14.0;
  // The splash reaches about a third of the short side before it falls to half strength
  const reach: f32 = (w < h ? w : h) * 0.3;
  const reach2: f32 = reach * reach;

  // Raw loads and stores: an indexed typed-array access compiles to a call that Binaryen inlines
  // only while this function stays small, and losing it halved the grid's speed-up
  const particleStart: usize = particles.dataStart;
  const gridStart: usize = grid.dataStart;
  const maxCol: i32 = gridCols - 2;
  const maxRow: i32 = gridRows - 2;
  const rowBytes: usize = (<usize>gridCols) << 3;

  for (let i: i32 = 0; i < count; i++) {
    const at: usize = particleStart + ((<usize>i) << 4);
    const x: f32 = load<f32>(at, 0);
    const y: f32 = load<f32>(at, 4);

    let vx: f32;
    let vy: f32;
    if (useGrid) {
      // Nodes (col, row) and (col + 1, row), then the same pair a row down: [cos, sin] each
      const gx: f32 = Mathf.max(x * invCell, 0.0);
      const gy: f32 = Mathf.max(y * invCell, 0.0);
      let col: i32 = <i32>gx;
      let row: i32 = <i32>gy;
      if (col > maxCol) col = maxCol;
      if (row > maxRow) row = maxRow;
      const fx: f32 = gx - <f32>col;
      const fy: f32 = gy - <f32>row;
      const top: usize = gridStart + <usize>row * rowBytes + ((<usize>col) << 3);
      const bottom: usize = top + rowBytes;
      const tc: f32 = load<f32>(top, 0);
      const ts: f32 = load<f32>(top, 4);
      const bc: f32 = load<f32>(bottom, 0);
      const bs: f32 = load<f32>(bottom, 4);
      const c0: f32 = tc + (load<f32>(top, 8) - tc) * fx;
      const s0: f32 = ts + (load<f32>(top, 12) - ts) * fx;
      const c1: f32 = bc + (load<f32>(bottom, 8) - bc) * fx;
      const s1: f32 = bs + (load<f32>(bottom, 12) - bs) * fx;
      const fc: f32 = c0 + (c1 - c0) * fy;
      const fs: f32 = s0 + (s1 - s0) * fy;
      // Blending unit vectors shortens them where the flow turns: back to full speed
      const len: f32 = Mathf.sqrt(fc * fc + fs * fs);
      const norm: f32 = len > 0.000001 ? speed / len : 0.0;
      vx = fc * norm;
      vy = fs * norm;
    } else {
      const angle: f32 = flowAngle(x, y, inv, t);
      vx = Mathf.cos(angle) * speed;
      vy = Mathf.sin(angle) * speed;
    }

    // Pointer attraction (eased, capped).
    if (pull > 0.0) {
      const dx: f32 = pcx - x;
      const dy: f32 = pcy - y;
      const scale: f32 = pull / (Mathf.sqrt(dx * dx + dy * dy) + 0.0001);
      vx += dx * scale;
      vy += dy * scale;
    }

    // Gust: a fixed share per particle (0.5..1.5, from a hash of its index), so it streaks
    if (windX != 0.0 || windY != 0.0) {
      const share: f32 = 0.5 + <f32>((<u32>i * 2654435761) >> 24) / 255.0;
      vx += windX * share;
      vy += windY * share;
    }

    // Splash: outward, falling off as reach² / (reach² + d²), cheaper than an exponential.
    if (push > 0.0) {
      const dx: f32 = x - bcx;
      const dy: f32 = y - bcy;
      const d2: f32 = dx * dx + dy * dy;
      const scale: f32 = (push * reach2) / ((reach2 + d2) * (Mathf.sqrt(d2) + 0.0001));
      vx += dx * scale;
      vy += dy * scale;
    }

    let nxp: f32 = x + vx;
    let nyp: f32 = y + vy;

    // Wrap around edges with a fresh trail anchor so lines don't span the screen.
    let wrapped: bool = false;
    if (nxp < 0.0) {
      nxp += w;
      wrapped = true;
    } else if (nxp >= w) {
      nxp -= w;
      wrapped = true;
    }
    if (nyp < 0.0) {
      nyp += h;
      wrapped = true;
    } else if (nyp >= h) {
      nyp -= h;
      wrapped = true;
    }

    // A restart is drawn like a wrap: a fresh trail anchor, so no line jumps across the field
    if (respawn > 0.0 && rnd() < respawn) {
      nxp = rnd() * w;
      nyp = rnd() * h;
      wrapped = true;
    }

    store<f32>(at, nxp, 0);
    store<f32>(at, nyp, 4);
    store<f32>(at, wrapped ? nxp : x, 8);
    store<f32>(at, wrapped ? nyp : y, 12);
  }
}

/** Byte offset of the particle buffer in WASM linear memory. */
export function particlePtr(): usize {
  return particles.dataStart;
}

/** Number of particles currently allocated. */
export function particleCount(): i32 {
  return count;
}

/** Floats per particle (x, y, prevX, prevY). */
export function stride(): i32 {
  return STRIDE;
}
