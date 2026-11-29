// SOLO RUN: one player, a string of rounds. The ladder (quota, clock,
// Caretaker speed, site rotation), the round-to-round flow over real sockets,
// the sealed one-seat room, and run-over reset.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  SOLO, soloQuotaMul, soloSpeedBonus, soloSeconds, soloSeverityCap, quotaFor, SEVERITY_CAP,
  MISSION, VAN_START, MAPS, type MissionResults,
} from "@last-stop/shared";
import { World } from "../sim/world.js";
import { bootServer, joinBot, joinExisting, sleep, waitFor, me, walkTo, stateOf, type Harness, type Bot } from "./helpers.js";

describe("solo ladder math", () => {
  it("round 1 is the plain solo shift; every knob steps up and caps", () => {
    expect(soloQuotaMul(1)).toBe(1);
    expect(soloQuotaMul(2)).toBeCloseTo(1.1, 10);
    expect(soloQuotaMul(50)).toBe(SOLO.QUOTA_MAX);
    expect(soloSpeedBonus(1)).toBe(0);
    expect(soloSpeedBonus(6)).toBeCloseTo(0.2, 10);
    expect(soloSpeedBonus(99)).toBe(SOLO.SPEED_MAX);
    expect(soloSeconds([], 1)).toBe(MISSION.TIME_S);
    expect(soloSeconds([], 2)).toBe(MISSION.TIME_S - SOLO.TIME_STEP);
    expect(soloSeconds([], 99)).toBe(SOLO.TIME_MIN);
    expect(soloSeverityCap(1)).toBe(SEVERITY_CAP);
    expect(soloSeverityCap(99)).toBe(SOLO.SEVERITY_MAX);
    // a run never deals a softer hand than co-op
    expect(soloSeverityCap(3)).toBeGreaterThan(SEVERITY_CAP);
  });

  it("round 0 / negative inputs read as round 1 (never divide-by-zero style surprises)", () => {
    expect(soloQuotaMul(0)).toBe(1);
    expect(soloSpeedBonus(-4)).toBe(0);
    expect(soloSeconds(["shortclock"], 0)).toBe(MISSION.TIME_S - 90);
  });
});

describe("solo ladder on the world", () => {
  it("co-op rooms get no ladder; solo rooms step it by round", () => {
    const w = new World();
    w.modifiers = [];
    expect(w.soloRun).toBe(false);
    expect(w.round).toBe(0);
    expect(w.roundSpeedBonus).toBe(0);
    expect(w.shiftSeconds()).toBe(MISSION.TIME_S);
    w.soloRun = true;
    w.round = 5;
    expect(w.roundSpeedBonus).toBeCloseTo(0.16, 10);
    expect(w.shiftSeconds()).toBe(MISSION.TIME_S - 4 * SOLO.TIME_STEP);
  });

  it("a solo mission's quota carries the round multiplier and rounds advance on a clear", () => {
    const w = new World();
    w.addPlayer("a", "A", 0, true);
    w.soloRun = true;
    w.modifiersOverride = ["storm", "bells", "wired"];
    w.testAtEscape = true;
    w.startMission();
    expect(w.round).toBe(1);
    expect(w.quota).toBe(quotaFor(w.lootTotal, 1, w.modifiers));
    // clear it: finish() -> pull -> finalize
    w.finish("escaped");
    for (let i = 0; i < 200 && w.phase !== "results"; i++) w.step(1 / 30);
    expect(w.phase).toBe("results");
    expect(w.roundsCleared).toBe(1);
    expect(w.round).toBe(2);
    expect(w.banked).toBe(Math.round(w.salvage));
    expect(w.nextMapId).toBe("drivein");
    const results = JSON.parse(w.state.resultsJson) as MissionResults;
    expect(results.solo).toMatchObject({ round: 1, roundsCleared: 1, runOver: false });
    expect(results.mapId).toBe("motel");
    // next round rolls straight in, on the other site, one rung up (the
    // testAtEscape knob lands it in the escape phase at once)
    expect(w.nextRound()).toBe(true);
    expect(w.phase).toBe("escape");
    expect(w.map.id).toBe("drivein");
    expect(w.round).toBe(2);
    expect(w.quota).toBe(Math.round(quotaFor(w.lootTotal, 1, w.modifiers) * 1.1));
    // the round cannot be skipped from anywhere but results
    expect(w.nextRound()).toBe(false);
  });

  it("a failed round ends the run; the lobby hands back a fresh ladder", () => {
    const w = new World("drivein");
    w.addPlayer("a", "A", 0, true);
    w.soloRun = true;
    w.testQuota = 10;
    w.testSeconds = 1;
    w.startMission();
    w.briefUntil = 0;
    for (let i = 0; i < 400 && w.phase !== "results"; i++) w.step(1 / 30);
    expect(w.phase).toBe("results");
    expect(w.state.outcome).toBe("timeout");
    expect(w.roundsCleared).toBe(0);
    expect(w.round).toBe(1);
    const results = JSON.parse(w.state.resultsJson) as MissionResults;
    expect(results.solo).toMatchObject({ round: 1, roundsCleared: 0, runOver: true });
    expect(results.mapId).toBe("drivein");
    expect(results.mapName).toBe(MAPS.drivein!.name);
    // a finished run cannot roll into a next round
    expect(w.nextRound()).toBe(false);
    w.returnToLobby();
    expect(w.phase).toBe("lobby");
    expect(w.round).toBe(0);
    expect(w.roundsCleared).toBe(0);
    expect(w.banked).toBe(0);
  });
});

describe("solo run over real sockets", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await bootServer();
  });
  afterAll(async () => {
    await h.close();
  });

  /** board the van at its lot spot and drive west until the results land */
  async function driveOut(bot: Bot): Promise<void> {
    const st = () => stateOf(bot);
    await walkTo(bot, VAN_START.x, VAN_START.z + 3.45, 1.0);
    bot.room.send("act", { k: "vanDoors" });
    await waitFor("van doors open", () => st().van.doorsOpen);
    bot.room.send("act", { k: "enterVan", driver: true });
    await waitFor("driving seat", () => me(bot).seat === 1);
    const targetYaw = -Math.PI / 2;
    const driveStart = Date.now();
    while (!(st().phase === "results" && st().outcome === "escaped")) {
      if (Date.now() - driveStart > 45000) throw new Error("drive-out timeout, van at " + st().van.x.toFixed(1));
      const yaw = st().van.yaw;
      let err = targetYaw - yaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      bot.room.send("in", { mx: Math.max(-1, Math.min(1, -err * 2)), mz: Math.abs(err) < 0.3 ? 1 : 0.3, yaw: targetYaw, sprint: false });
      await sleep(120);
    }
    bot.room.send("in", { mx: 0, mz: 0, yaw: targetYaw });
  }

  it("runs round 1 -> clear -> gas stop -> round 2 on the other site -> timeout ends the run -> fresh run", async () => {
    // the short clock (testSeconds) applies to every round in the room: long
    // enough to drive round 1 out, short enough that round 2 times out soon
    const bot = await joinBot(h, "Loner", { solo: true, testAt: "escape", testSeconds: 45 });
    const st = () => stateOf(bot);
    try {
      await waitFor("player synced", () => st().players.get(bot.sid) !== undefined);

      // a sealed room: one seat, no second player
      expect(st().solo).toBe(true);
      expect(st().round).toBe(0);
      expect(st().mapId).toBe("motel");
      await expect(joinExisting(h, bot.room.roomId, "Intruder")).rejects.toThrow();
      await sleep(300);
      expect(st().players.size).toBe(1);

      // clock in without readying up
      expect(me(bot).ready).toBe(false);
      bot.room.send("act", { k: "start" });
      await waitFor("round 1 escape", () => st().phase === "escape", 12000);
      expect(st().round).toBe(1);
      expect(st().roundsCleared).toBe(0);
      expect(st().banked).toBe(0);

      // clear round 1
      await driveOut(bot);
      let results = JSON.parse(st().resultsJson) as MissionResults;
      expect(results.outcome).toBe("escaped");
      expect(results.solo).toMatchObject({ round: 1, roundsCleared: 1, runOver: false });
      expect(results.solo!.banked).toBe(Math.round(results.salvage));
      expect(st().banked).toBe(Math.round(results.salvage));
      expect(st().round).toBe(2);
      expect(st().nextMapId).toBe("drivein");

      // the gas-stop detour keeps the ladder and shows the next site
      bot.room.send("act", { k: "lobby" });
      await waitFor("back in the crew room", () => st().phase === "lobby", 5000);
      expect(st().round).toBe(2);
      expect(st().roundsCleared).toBe(1);
      expect(st().banked).toBe(Math.round(results.salvage));
      expect(st().mapId).toBe("drivein");
      // still sealed, still no ready-up needed
      expect(me(bot).ready).toBe(false);
      bot.room.send("act", { k: "start" });
      await waitFor("round 2 escape", () => st().phase === "escape", 12000);
      expect(st().round).toBe(2);
      expect(st().mapId).toBe("drivein");
      const expected = Math.round(quotaFor(st().lootTotal, 1, [...st().modifiers]) * soloQuotaMul(2));
      expect(st().quota).toBe(expected);

      // round 2 times out: the run is over, the bank is kept
      const banked = st().banked;
      await waitFor("timeout ends the run", () => st().phase === "results" && st().outcome === "timeout", 70000);
      results = JSON.parse(st().resultsJson) as MissionResults;
      expect(results.solo).toMatchObject({ round: 2, roundsCleared: 1, banked, runOver: true });
      expect(results.mapId).toBe("drivein");

      // a finished run goes back to a fresh ladder in the crew room
      bot.room.send("act", { k: "replay" });
      await waitFor("fresh run lobby", () => st().phase === "lobby", 5000);
      expect(st().round).toBe(0);
      expect(st().roundsCleared).toBe(0);
      expect(st().banked).toBe(0);
    } finally {
      bot.room.leave();
    }
  }, 180000);

  it("a cleared round rolls straight into the next one (no lobby)", async () => {
    const bot = await joinBot(h, "Roller", { solo: true, testAt: "escape" });
    const st = () => stateOf(bot);
    try {
      await waitFor("player synced", () => st().players.get(bot.sid) !== undefined);
      bot.room.send("act", { k: "start" });
      await waitFor("escape", () => st().phase === "escape", 12000);
      await driveOut(bot);
      await waitFor("results", () => st().phase === "results", 15000);
      expect(st().round).toBe(2);
      bot.room.send("act", { k: "replay" });
      // no crew room in between: the next shift is under way at once (the
      // testAtEscape knob skips its briefing straight into the mission)
      await waitFor("round 2 mission", () => st().phase === "escape" || st().phase === "briefing", 5000);
      expect(st().round).toBe(2);
      expect(st().mapId).toBe("drivein");
      expect(st().resultsJson).toBe("");
      for (const it of st().items.values()) {
        const d = MAPS.drivein!;
        expect([...d.lootSpawns, ...d.partSpawns].some((s) => Math.hypot(s.x - it.x, s.z - it.z) < 0.6), it.defId).toBe(true);
      }
    } finally {
      bot.room.leave();
    }
  }, 120000);

  it("co-op rooms keep the ready-up gate and never report a solo run", async () => {
    const bot = await joinBot(h, "CrewMate", { testAt: "escape" });
    const st = () => stateOf(bot);
    try {
      await waitFor("player synced", () => st().players.get(bot.sid) !== undefined);
      expect(st().solo).toBe(false);
      expect(st().round).toBe(0);
      bot.room.send("act", { k: "start" });
      await sleep(500);
      expect(st().phase).toBe("lobby"); // not ready -> no start
      bot.room.send("act", { k: "lobby" }); // solo-only act: ignored here
      await sleep(200);
      expect(st().phase).toBe("lobby");
    } finally {
      bot.room.leave();
    }
  }, 20000);
});
