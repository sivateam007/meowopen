// The one place that decides how heavy this build is allowed to be.
//
// The simulation sizes (pedestrians, cars) and a few render choices are absolute costs: they cost the same
// on a phone as on a desktop, while a phone CPU is several times slower and its GPU is bandwidth bound.
// So instead of shipping one fixed budget to every visitor, pick a budget once at load from signals the
// codebase already uses elsewhere (audio-system.js limits motors by hardwareConcurrency, touch-controls.js
// keys off a coarse pointer) but which nothing in the render path ever consulted.
//
// Kept deliberately dependency-free and synchronous: it is imported by modules that run before the renderer
// exists, and a wrong answer here only costs frames, never correctness.

const hasMatchMedia = typeof matchMedia === 'function';

// Touch input implies a phone or tablet: the GPU is a tiling part, the CPU is shared with the radio and
// the compositor, and the screen is small enough that a lower internal resolution is invisible.
export const COARSE_POINTER = hasMatchMedia && matchMedia('(pointer: coarse)').matches;

// Core count and reported memory are the honest signals for "how much simulation can this run without
// dropping frames". Both are hints rather than guarantees, so each is only trusted when present.
const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined;
const memory = typeof navigator !== 'undefined' ? navigator.deviceMemory : undefined;

export const LOW_CPU = (typeof cores === 'number' && cores <= 4) ||
  (typeof memory === 'number' && memory <= 4);

// The tier the rest of the code branches on. Phones and small machines get the reduced budget; everything
// else keeps the full city.
export const SMALL_DEVICE = COARSE_POINTER || LOW_CPU;

// Simulation budgets. Halving these roughly halves the per-frame main-thread work in pedestrian-system.js
// and traffic.js, which is where a phone spends its frame: the render already shades far fewer pixels than
// a desktop does (setPixelRatio(1.0) over a phone-sized canvas), so the crowd, not the shader, is the limit.
export const PED_POOL = SMALL_DEVICE ? 240 : 480;
export const PED_BASE_COUNT = SMALL_DEVICE ? 170 : 340;
export const CAR_COUNT = SMALL_DEVICE ? 100 : 200;
