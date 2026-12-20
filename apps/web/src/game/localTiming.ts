// Timing rules for "Play solo locally" — the authoritative sim running inside
// the browser's frame loop instead of on the server. Kept apart from
// localSolo.ts (which pulls the whole server sim in) so the engine and the
// tests can import these without bundling it.
import { TICK_DT } from "@last-stop/shared";

/** Longest stretch of wall-clock one frame may catch up on. A tick costs
 *  ~0.05 ms, so two seconds of them is about 3 ms of work — the cap only
 *  bounds the jump after a hidden tab, a debugger pause or system sleep.
 *
 *  It used to be 0.15 s, which put the ENTIRE world in slow motion on any
 *  frame slower than ~7 fps (a 0.6 s frame ran at a quarter speed): enemies,
 *  vans and the shift clock all crawled while the predictor's own 0.05 s
 *  clamp dragged the player behind them. The real server is never
 *  frame-capped, so local solo was the one mode where "the server was slow".
 *  Two seconds keeps real time down to 0.5 fps — a software-rendered browser
 *  on integrated graphics measures ~1-2 fps at the default preset. */
export const LOCAL_MAX_FRAME_S = 2;

/** How far behind its newest tick the local sim's interpolated things (the
 *  van, the cart, the Caretaker) render.
 *
 *  A network room needs 120 ms because patches arrive late and jittery. The
 *  local sim ticks on a known clock a few lines up, so ONE tick is enough:
 *  patches are stamped at tick boundaries and the render time always falls
 *  inside the last real segment — pure interpolation. Zero was tried and
 *  measured worse: the extrapolator cannot see a turn starting until the
 *  tick lands, and the first steering tick then arrived in a single frame —
 *  4.3-4.6 deg at once, 1.9x the steady per-frame turn at 60 Hz and 5.2x at
 *  144 Hz (one tick keeps every frame within 1.03x) while cutting
 *  steer-to-screen from ~150 ms to ~30 ms. */
export const LOCAL_INTERP_DELAY_MS = TICK_DT * 1000;
