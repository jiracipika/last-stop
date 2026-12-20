// "Play solo locally" runs the authoritative World inside the browser's frame
// loop (apps/web/src/localSolo.ts): the same sim as the server, no wire. These
// tests drive the REAL LocalSolo + Predictor through the engine's frame
// protocol (feed at the top of the frame -> ticks -> LocalSolo.track) at
// several frame rates and pin what made local play feel slow and rubber-bandy
// on a weak machine, where no other mode suffered from it:
//
//   - the sim was capped at 0.15 s per frame, so below ~7 fps the WHOLE world
//     ran in slow motion (0.30x at 2 fps) while the real server never does;
//   - the predictor's 0.05 s clamp moved the body at a fraction of real speed
//     and the ring reconcile then yanked it up to ~50 cm per tick;
//   - input shipped on the 20 Hz wire cadence, 50-500 ms after the key press;
//   - the driver's camera carried the network's 120 ms interpolation delay.
//
// The numbers quoted in the assertions were measured with a side-by-side
// replay of the old loop (f1adab7) and this one; the bounds sit above the
// measurement with room for float and tick phase, and well below the old
// behaviour.
import { describe, expect, it } from "vitest";
import { PLAYER, TICK_DT, SnapBuf } from "@last-stop/shared";
import { LocalSolo } from "../../../web/src/localSolo.js";
import { Predictor } from "../../../web/src/game/predict.js";
import { LOCAL_INTERP_DELAY_MS, LOCAL_MAX_FRAME_S } from "../../../web/src/game/localTiming.js";
import type { FrameInput } from "../../../web/src/game/input.js";
import type { Body } from "@last-stop/shared";

process.env.LS_DISABLE_ENEMY = "1";

type Fi = FrameInput;
const IDLE: Fi = { mx: 0, mz: 0, yaw: 0, pitch: 0, sprint: false, jump: false, brake: false, interact: false, stabilize: false };

interface Rig {
  solo: LocalSolo;
  pred: Predictor;
  fps: number;
  f: number;
  seq: number;
  /** displacement of every adopt(): what reconciliation actually moved */
  corrections: number[];
}

/** One browser frame, in the engine's order (Engine.frameInner + stepSelf). */
function frame(rig: Rig, fi: Fi): void {
  const { solo, pred } = rig;
  const w = solo.world;
  const p = solo.player;
  const me = w.state.players.get("local")!;
  const playing = w.phase === "arrive" || w.phase === "scavenge" || w.phase === "escape";
  // 1. top of the frame: feedLocalInput()
  w.setMoveInput(p, {
    ...fi,
    jump: playing && me.seat === 0 && fi.jump,
    brake: playing && me.seat > 0 && fi.brake,
    interact: false,
    seq: ++rig.seq,
  });
  // 2. ticks
  solo.advance(rig.f);
  // 3. stepSelf(): pinned to the authority, or glued to it
  if (!playing || me.seat || me.downed || me.dead || me.hidden) {
    pred.reset(me.x, me.z, me.yaw);
    return;
  }
  pred.carrying = me.carrying || me.carryBody;
  solo.track(pred, rig.f, fi, pred.speedFor(w.state, "local", fi));
}

/** Boot a local solo shift and run its briefing out, the way the engine does. */
function openRig(fps: number, arrive: boolean): Rig {
  const solo = new LocalSolo("Rookie", 0, 0, () => {});
  solo.world.arriveEnabled = arrive;
  solo.act({ k: "start" });
  const pred = new Predictor(() => solo.world.playerColliders());
  const rig: Rig = { solo, pred, fps, f: 1 / fps, seq: 0, corrections: [] };
  const adopt = pred.adopt.bind(pred);
  pred.adopt = (auth: Body) => {
    const x = pred.body.x;
    const z = pred.body.z;
    adopt(auth);
    rig.corrections.push(Math.hypot(pred.body.x - x, pred.body.z - z));
  };
  const yaw = solo.player.yaw;
  for (let i = 0; i < fps * 12 && solo.world.phase === "briefing"; i++) frame(rig, { ...IDLE, yaw });
  expect(solo.world.phase).toBe(arrive ? "arrive" : "scavenge");
  return rig;
}

const RATES = [144, 60, 30, 20, 10, 5, 2];

describe("local solo: the sim keeps wall-clock time", () => {
  it.each([
    [2, 4],
    [1.5, 3],
  ])("advances %s fps frames in real time over %s s (was 0.30x: slow motion)", (fps, seconds) => {
    const rig = openRig(fps, false);
    const t0 = rig.solo.world.t;
    const frames = Math.round(seconds * fps);
    const yaw = rig.solo.player.yaw;
    for (let k = 0; k < frames; k++) frame(rig, { ...IDLE, yaw });
    const advanced = rig.solo.world.t - t0;
    const wall = frames / fps;
    expect(advanced).toBeGreaterThan(wall - TICK_DT - 1e-9);
    expect(advanced).toBeLessThanOrEqual(wall + 1e-9);
  });

  it("still bounds the catch-up after a hidden tab", () => {
    const solo = new LocalSolo("Rookie", 0, 0, () => {});
    const t0 = solo.world.t;
    expect(solo.advance(60)).toBe(true);
    expect(solo.world.t - t0).toBeLessThanOrEqual(LOCAL_MAX_FRAME_S + 1e-9);
    expect(solo.world.t - t0).toBeGreaterThan(LOCAL_MAX_FRAME_S - TICK_DT);
    // and reports the slice of the frame its last tick did not cover
    expect(solo.remainder).toBeGreaterThanOrEqual(0);
    expect(solo.remainder).toBeLessThan(TICK_DT);
  });
});

describe("local solo: the body moves at its real speed", () => {
  it.each(RATES)("walks at PLAYER.WALK at %i fps (was 0.67 m/s at 2 fps)", (fps) => {
    const rig = openRig(fps, false);
    const yaw = rig.solo.player.yaw;
    const press = Math.round(0.5 * fps);
    const release = Math.round(2.5 * fps);
    const from = press + Math.round(0.5 * fps); // ramp is long over (tau = 71 ms)
    const end = Math.round(3.0 * fps);
    let atFrom = { x: 0, z: 0 };
    let atTo = { x: 0, z: 0 };
    for (let k = 0; k <= end; k++) {
      frame(rig, { ...IDLE, yaw, mz: k >= press && k < release ? 1 : 0 });
      const at = { x: rig.pred.renderX(), z: rig.pred.renderZ() };
      if (k === from) atFrom = at;
      if (k === release - 1) atTo = at;
    }
    const seconds = (release - 1 - from) / fps;
    const walked = Math.hypot(atTo.x - atFrom.x, atTo.z - atFrom.z);
    // every frame of the window is at full speed: distance is speed x time
    expect(Math.abs(walked - PLAYER.WALK * seconds)).toBeLessThan(PLAYER.WALK * seconds * 0.02 + 0.01);
  });
});

describe("local solo: nothing drags the body", () => {
  /** W held, A/D alternated every 250 ms — the direction changes of real play. */
  function strafe(rig: Rig, seconds: number): { maxCorrection: number; worstSpeedError: number; slowestSpeedError: number; againstSim: number } {
    const yaw = rig.solo.player.yaw;
    rig.corrections.length = 0;
    let worstSpeedError = 0;
    let slowestSpeedError = 0;
    let againstSim = 0;
    let lastChange = -Infinity;
    let prevKey = "";
    let prevView = { x: rig.pred.renderX(), z: rig.pred.renderZ() };
    const frames = Math.round(seconds * rig.fps);
    for (let k = 0; k < frames; k++) {
      const t = k / rig.fps;
      const tap = t >= 0.5 && t < seconds - 0.5;
      const side = Math.floor((t - 0.5) / 0.25) % 2 === 0 ? -1 : 1;
      const mz = t >= 0.5 && t < seconds - 0.5 ? 1 : 0;
      if (`${mz}${tap ? side : 0}` !== prevKey) lastChange = t;
      prevKey = `${mz}${tap ? side : 0}`;
      frame(rig, { ...IDLE, yaw, mz, mx: tap ? side : 0 });
      const view = { x: rig.pred.renderX(), z: rig.pred.renderZ() };
      const step = { x: view.x - prevView.x, z: view.z - prevView.z };
      const body = rig.solo.player.body;
      // once the sim's own ramp is over (tau = 71 ms), the view's speed is
      // the sim's speed — rubber-banding would show as a view that stalls
      // (negative error) or surges while the sim is steady
      if (t - lastChange > 0.25 && Math.hypot(body.vx, body.vz) > PLAYER.WALK * 0.9) {
        const error = Math.hypot(step.x, step.z) * rig.fps - Math.hypot(body.vx, body.vz);
        worstSpeedError = Math.max(worstSpeedError, Math.abs(error));
        slowestSpeedError = Math.min(slowestSpeedError, error);
        if (step.x * body.vx + step.z * body.vz < 0) againstSim++;
      }
      prevView = view;
    }
    return { maxCorrection: Math.max(0, ...rig.corrections), worstSpeedError, slowestSpeedError, againstSim };
  }

  it.each([30, 10, 5, 2])("needs no correction at all at %i fps (a frame is a whole number of ticks)", (fps) => {
    const rig = openRig(fps, false);
    // float dust only (1e-14): the predictor and the sim integrate the same input in the same slices
    expect(strafe(rig, 4).maxCorrection).toBeLessThan(1e-9);
  });

  it.each([144, 60, 20])("corrects by at most 8 cm per tick under direction changes at %i fps (was a 20 % drag on every tick)", (fps) => {
    const rig = openRig(fps, false);
    // measured 4.0-5.3 cm: the sim applies a new key from its tick start, the
    // look-ahead had used the old one for the leftover slice of the frame
    expect(strafe(rig, 4).maxCorrection).toBeLessThan(0.08);
  });

  it.each(RATES)("never stalls, surges or moves against the sim at %i fps (was 0.67 m/s with zero-speed frames at 2 fps)", (fps) => {
    const rig = openRig(fps, false);
    const { worstSpeedError, slowestSpeedError, againstSim } = strafe(rig, 4);
    // measured 0.12-0.16 m/s, all of it the decaying tail of a correction
    expect(worstSpeedError).toBeLessThan(0.3);
    expect(slowestSpeedError).toBeGreaterThan(-0.05);
    expect(againstSim).toBe(0);
  });
});

describe("local solo: input reaches the sim at once", () => {
  it.each([144, 60])("a key press moves the sim within one tick at %i fps (was 50-62 ms on the 20 Hz cadence)", (fps) => {
    const rig = openRig(fps, false);
    const yaw = rig.solo.player.yaw;
    const start = { x: rig.solo.player.body.x, z: rig.solo.player.body.z };
    const viewStart = { x: rig.pred.renderX(), z: rig.pred.renderZ() };
    const press = Math.round(0.5 * fps);
    let simMovedAfter = -1;
    let viewMovedOnPressFrame = 0;
    for (let k = 0; k <= press + fps; k++) {
      const held = k >= press;
      frame(rig, { ...IDLE, yaw, mz: held ? 1 : 0 });
      if (!held) continue;
      const simMoved = Math.hypot(rig.solo.player.body.x - start.x, rig.solo.player.body.z - start.z) > 1e-3;
      if (simMovedAfter < 0 && simMoved) simMovedAfter = (k - press) / fps;
      if (k === press) viewMovedOnPressFrame = Math.hypot(rig.pred.renderX() - viewStart.x, rig.pred.renderZ() - viewStart.z);
    }
    // the view answers on the very frame the key is sampled
    expect(viewMovedOnPressFrame).toBeGreaterThan(5e-4);
    // the sim at its next tick boundary (measured 28 ms / 17 ms)
    expect(simMovedAfter).toBeLessThanOrEqual(TICK_DT + 1 / fps + 1e-9);
  });
});

describe("local solo: jumps", () => {
  it.each([144, 60])("jumps once, lifting off on the press frame with no eye pop at %i fps", (fps) => {
    // five presses spread across one tick: every tick boundary phase
    const presses = [0, 0.2, 0.4, 0.6, 0.8].map((phase) => fps + Math.round(phase * TICK_DT * fps));
    for (const press of presses) {
      const rig = openRig(fps, false);
      const yaw = rig.solo.player.yaw;
      let liftoffs = 0;
      let airborne = false;
      let liftFrame = -1;
      let biggestStep = 0;
      let prevY = rig.pred.body.y;
      for (let k = 0; k < press + fps * 2; k++) {
        frame(rig, { ...IDLE, yaw, jump: k === press });
        if (!rig.pred.body.grounded && !airborne) {
          liftoffs++;
          liftFrame = k;
        }
        airborne = !rig.pred.body.grounded;
        biggestStep = Math.max(biggestStep, Math.abs(rig.pred.body.y - prevY));
        prevY = rig.pred.body.y;
      }
      expect(liftoffs).toBe(1);
      expect(liftFrame - press).toBeLessThanOrEqual(1);
      // the natural first-frame rise is (JUMP_V - g dt) dt; adopting the
      // sim's liftoff (a tick early) used to pop the eye up to 14 cm at 144 Hz
      expect(biggestStep).toBeLessThanOrEqual(PLAYER.JUMP_V / fps + 1e-6);
      expect(rig.pred.body.grounded).toBe(true);
    }
  });

  it("takes the sim's arc when its tick caught a press this body was still grounded for", () => {
    const rig = openRig(60, false);
    // the sim lifts off; the predictor is left standing: adopt must not lose it
    Object.assign(rig.solo.player.body, { y: 0.1, vy: PLAYER.JUMP_V - 4, grounded: false });
    rig.pred.adopt(rig.solo.player.body);
    expect(rig.pred.body.grounded).toBe(false);
    expect(rig.pred.body.y).toBeCloseTo(0.1);
  });

  it("hard-cuts a teleport-class jump instead of gliding", () => {
    const rig = openRig(60, false);
    rig.solo.player.body.x += 5;
    rig.pred.adopt(rig.solo.player.body);
    expect(rig.pred.body.x).toBeCloseTo(rig.solo.player.body.x);
    expect(rig.pred.renderX()).toBeCloseTo(rig.pred.body.x);
    expect(rig.pred.visX).toBe(0);
  });
});

describe("local solo: the driver's camera", () => {
  it("steers to the screen in under 60 ms at 60 fps without a first-tick jolt (was 150 ms)", () => {
    const rig = openRig(60, true);
    const solo = rig.solo;
    const f = rig.f;
    const delayMs = LOCAL_INTERP_DELAY_MS; // what Engine.interpDelayMs uses for a local sim
    expect(delayMs).toBe(TICK_DT * 1000);
    const vanBuf = new SnapBuf();
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    let lastPatchAt = 0;
    let nowMs = 1000;
    let camPrev = 0;
    let simPrev = 0;
    let steerToSim = -1;
    let steerToCam = -1;
    let biggestTurn = 0;
    let turnSum = 0;
    let turnFrames = 0;
    const frames = Math.round(3.2 * 60);
    for (let k = 0; k < frames; k++) {
      const t = k * f;
      const steering = t >= 2.0 && t < 2.7;
      const simT = solo.world.t;
      frame(rig, { ...IDLE, yaw: solo.player.yaw, mz: t >= 0.3 && t < 3.1 ? 1 : 0, mx: steering ? -1 : 0 });
      if (solo.world.t !== simT) lastPatchAt = nowMs - solo.remainder * 1000;
      const v = solo.world.state.van;
      vanBuf.push(lastPatchAt || nowMs, v.x, v.z, v.yaw);
      const cam = vanBuf.sample(nowMs - delayMs) ?? { yaw: v.yaw };
      const camTurn = Math.abs(wrap(cam.yaw - camPrev));
      const simTurn = Math.abs(wrap(v.yaw - simPrev));
      if (steering) {
        if (steerToSim < 0 && simTurn > (0.2 * Math.PI) / 180) steerToSim = (t - 2.0) * 1000;
        if (steerToCam < 0 && camTurn > (0.2 * Math.PI) / 180) steerToCam = (t - 2.0) * 1000;
        if (camTurn > (0.05 * Math.PI) / 180) {
          biggestTurn = Math.max(biggestTurn, camTurn);
          turnSum += camTurn;
          turnFrames++;
        }
      }
      camPrev = cam.yaw;
      simPrev = v.yaw;
      nowMs += f * 1000;
    }
    expect(steerToSim).toBeGreaterThanOrEqual(0);
    expect(steerToSim).toBeLessThanOrEqual(TICK_DT * 1000 + 1000 / 60 + 1e-6);
    expect(steerToCam).toBeGreaterThanOrEqual(0);
    expect(steerToCam).toBeLessThan(60);
    // evenly spread: no frame turns noticeably harder than the steady per-frame
    // turn (measured 1.01x). With zero delay the first steering tick lands in
    // one frame: 1.85x at 60 fps, 5.2x at 144 fps.
    const steady = turnSum / Math.max(1, turnFrames);
    expect(steady).toBeGreaterThan(0);
    expect(biggestTurn / steady).toBeLessThan(1.3);
  });
});
