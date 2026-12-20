import { TICK_DT, type MoveInput } from "@last-stop/shared";
import { World, type GameEvent } from "../../server/src/sim/world.js";
import { handleAction } from "../../server/src/sim/actions.js";
import type { Predictor } from "./game/predict.js";
import { LOCAL_MAX_FRAME_S } from "./game/localTiming.js";

export class LocalSolo {
  readonly world = new World();
  readonly player;
  /** wall-clock banked toward the next tick; always < TICK_DT between frames */
  private elapsed = 0;
  /** whether the last advance() ran at least one tick, i.e. `player.body` is fresh */
  private ticked = false;
  private readonly lastAction = new Map<string, number>();

  constructor(nick: string, color: number, hat: number, private readonly emit: (event: GameEvent) => void) {
    this.world.soloRun = true;
    this.world.arriveEnabled = true;
    this.player = this.world.addPlayer("local", nick, color, true, hat);
    this.world.syncAll();
  }

  /** Run the sim forward by `dt` wall-clock seconds in fixed ticks (clamped
   *  to LOCAL_MAX_FRAME_S). Returns true when at least one tick ran — the
   *  engine stamps that frame as a fresh state patch. */
  advance(dt: number): boolean {
    this.ticked = false;
    this.elapsed += Math.min(LOCAL_MAX_FRAME_S, Math.max(0, dt));
    while (this.elapsed >= TICK_DT) {
      this.elapsed -= TICK_DT;
      this.world.step(TICK_DT);
      this.ticked = true;
    }
    if (!this.ticked) return false;
    for (const event of this.world.events.splice(0)) this.emit(event);
    return true;
  }

  /** Seconds between the last tick boundary and "now" (0 when no tick ran in
   *  the last frame). Interpolated things stamp their patch at the boundary
   *  and let the buffer extrapolate across this gap. */
  get remainder(): number {
    return this.ticked ? this.elapsed : 0;
  }

  /** Keep a predictor glued to the sim for the frame that just advanced.
   *  Call AFTER advance() and AFTER this frame's input was fed to the sim:
   *  both then integrate the same input over the same frame.
   *
   *  Same thread, so there is nothing to wait for. When a tick ran, its
   *  boundary sits inside the frame that just passed: the predictor first
   *  walks its own share of the frame up to that boundary (tick-sized steps,
   *  so it integrates the way the sim did), adopts the sim's body there —
   *  any real difference parks in the render offset — and covers the rest of
   *  the frame from that fact. With no tick it simply keeps predicting.
   *  Either way it is never more than one tick past the truth, so nothing
   *  needs smoothing: the 20 %-per-tick drag of the network reconcile would
   *  only add lag here. */
  track(pred: Predictor, frameDt: number, input: MoveInput & { interact: boolean }, speed: number): void {
    // same clamp advance() used, so the two always cover the same frame
    frameDt = Math.min(LOCAL_MAX_FRAME_S, Math.max(0, frameDt));
    if (!this.ticked) {
      pred.step(frameDt, input, speed);
      return;
    }
    for (let pre = Math.max(0, frameDt - this.elapsed); pre > 1e-9; pre -= TICK_DT) {
      pred.step(Math.min(TICK_DT, pre), input, speed);
    }
    pred.adopt(this.player.body);
    // past the boundary the sim has already consumed this frame's jump: the
    // look-ahead must not fire it a second time
    pred.step(this.elapsed, { ...input, jump: false }, speed);
  }

  act(data: Record<string, unknown>): void {
    handleAction(this.world, this.player, data, (kind, minGap) => {
      const now = this.world.t;
      if (now - (this.lastAction.get(kind) ?? -Infinity) < minGap) return false;
      this.lastAction.set(kind, now);
      return true;
    }, this.emit);
  }
}
