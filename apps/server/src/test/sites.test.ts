// Recovery sites: every site validates, the world can swap between them from
// the crew room, and a mission deals that site's loot, doors and hide spots.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MAPS, MAP_IDS, validateMap, MOTEL, dist2d, planSpawns, mulberry32, type MapDef } from "@last-stop/shared";
import { World } from "../sim/world.js";
import { bootServer, joinBot, joinExisting, sleep, waitFor, stateOf, type Harness } from "./helpers.js";

describe("site data", () => {
  it("every registered site passes integrity (walls, nav, spawns, road, drive-in approach)", () => {
    for (const id of MAP_IDS) {
      // new sites meet the strict bar (nav edges clear of props too)
      expect(validateMap(MAPS[id]!, id !== MOTEL.id), id).toEqual([]);
    }
  });

  it("the motel keeps its lenient legacy reading AND passes the strict one except for one known edge", () => {
    expect(validateMap(MAPS.motel!, false)).toEqual([]);
    // the front-yard sedan clips one yard edge — the AI slides around it
    const strict = validateMap(MAPS.motel!, true);
    expect(strict.filter((p) => p.includes("crosses prop")).length).toBeLessThanOrEqual(1);
    expect(strict.filter((p) => !p.includes("crosses prop"))).toEqual([]);
  });

  it("both sites share the lot envelope, gate, road and finish so course + bounds hold", () => {
    for (const id of MAP_IDS) {
      const m = MAPS[id]!;
      expect(m.bounds, id).toEqual(MAPS.motel!.bounds);
      expect(m.gate, id).toEqual(MAPS.motel!.gate);
      expect(m.road, id).toEqual(MAPS.motel!.road);
      expect(m.finishX, id).toBe(MAPS.motel!.finishX);
      expect(m.course.PARK, id).toEqual(MAPS.motel!.course.PARK);
      expect(m.playerSpawns, id).toEqual(MAPS.motel!.playerSpawns);
    }
  });

  it("the drive-in is a genuinely different site", () => {
    const d = MAPS.drivein!;
    expect(d.doors.map((x) => x.id)).not.toEqual(MOTEL.doors.map((x) => x.id));
    expect(d.navNodes.map((n) => n.id)).not.toEqual(MOTEL.navNodes.map((n) => n.id));
    expect(d.hideSpots.length).toBeGreaterThanOrEqual(3);
    expect(d.rooms.length).toBeGreaterThanOrEqual(6);
    expect(d.theme.lights.length).toBeGreaterThan(5);
  });

  it("a drive-in spawn plan only deals loot and the part onto drive-in spawn points", () => {
    const d = MAPS.drivein!;
    for (let seed = 0; seed < 40; seed++) {
      const plan = planSpawns(mulberry32(seed), 1 + (seed % 4), d.lootSpawns, d.partSpawns);
      const near = (p: { x: number; z: number }, list: { x: number; z: number }[]) => list.some((s) => dist2d(s.x, s.z, p.x, p.z) < 0.6);
      for (const it of plan.items) expect(near(it, d.lootSpawns), `seed ${seed} ${it.defId}`).toBe(true);
      expect(near(plan.part, d.partSpawns), `seed ${seed} part`).toBe(true);
    }
  });
});

describe("site swap (world level)", () => {
  it("opens on the motel and swaps to another site from the lobby", () => {
    const w = new World();
    expect(w.map.id).toBe("motel");
    w.addPlayer("a", "A", 0, true);
    expect(w.setNextMap("drivein")).toBe(true);
    expect(w.map.id).toBe("drivein");
    expect(w.state.mapId).toBe("drivein");
    expect(w.state.nextMapId).toBe("drivein");
    expect([...w.state.doors.keys()]).toEqual(MAPS.drivein!.doors.map((d) => d.id));
    expect(w.doors.size).toBe(MAPS.drivein!.doors.length);
    // the van + cart sit at the new site's spawns and the crew re-spawns on it
    expect(w.van.x).toBe(MAPS.drivein!.vanStart.x);
    expect(w.cart.x).toBe(MAPS.drivein!.cartStart.x);
    const p = w.players.get("a")!;
    const s = MAPS.drivein!.playerSpawns[0]!;
    expect(dist2d(p.body.x, p.body.z, s.x, s.z)).toBeLessThan(0.01);
    w.syncAll();
    expect(w.state.van.x).toBe(MAPS.drivein!.vanStart.x);
    expect(w.state.cart.x).toBe(MAPS.drivein!.cartStart.x);
  });

  it("rejects unknown ids and any pick outside the lobby", () => {
    const w = new World("drivein");
    expect(w.map.id).toBe("drivein");
    expect(w.setNextMap("nowhere")).toBe(false);
    expect(w.setNextMap("motel")).toBe(true);
    w.addPlayer("a", "A", 0, true);
    w.startMission();
    expect(w.phase).toBe("briefing");
    expect(w.setNextMap("drivein")).toBe(false);
    expect(w.map.id).toBe("motel");
  });

  it("a mission started after a pick runs on the picked site", () => {
    const w = new World();
    w.addPlayer("a", "A", 0, true);
    w.setNextMap("drivein");
    w.startMission();
    const d = MAPS.drivein!;
    for (const it of w.items.values()) {
      const onSite = [...d.lootSpawns, ...d.partSpawns].some((s) => dist2d(s.x, s.z, it.body.x, it.body.z) < 0.6);
      expect(onSite, `${it.id} ${it.defId} at ${it.body.x},${it.body.z}`).toBe(true);
    }
    // hide spots resolve against the active site
    const spot = d.hideSpots[0]!;
    const p = w.players.get("a")!;
    p.body.x = spot.standX;
    p.body.z = spot.standZ;
    p.seat = 0;
    w.phase = "scavenge";
    expect(w.tryHide(p, spot.id)).toBe(true);
    expect(p.hidden).toBe(true);
  });
});

describe("site pick over real sockets", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await bootServer();
  });
  afterAll(async () => {
    await h.close();
  });

  it("the host picks the next site in the crew room; a guest cannot; it locks once the shift starts", async () => {
    const host = await joinBot(h, "Host");
    const guest = await joinExisting(h, host.room.roomId, "Guest");
    await waitFor("both seated", () => stateOf(host).players.size === 2);
    await sleep(200);
    expect(stateOf(host).mapId).toBe("motel");

    guest.room.send("act", { k: "map", id: "drivein" });
    await sleep(400);
    expect(stateOf(host).nextMapId).toBe("motel");

    host.room.send("act", { k: "map", id: "drivein" });
    await waitFor("pick lands", () => stateOf(host).nextMapId === "drivein" && stateOf(host).mapId === "drivein", 5000);
    // replicated to the guest on the same room state
    expect(stateOf(guest).mapId).toBe("drivein");
    expect([...stateOf(guest).doors.keys()]).toEqual(MAPS.drivein!.doors.map((d) => d.id));

    // locked mid-shift: a later pick is ignored
    for (const b of [host, guest]) b.room.send("act", { k: "ready" });
    await waitFor("ready", () => stateOf(host).players.get(host.sid)!.ready && stateOf(host).players.get(guest.sid)!.ready);
    host.room.send("act", { k: "start" });
    await waitFor("briefing", () => stateOf(host).phase === "briefing", 8000);
    host.room.send("act", { k: "map", id: "motel" });
    await sleep(400);
    expect(stateOf(host).mapId).toBe("drivein");
    expect(stateOf(host).nextMapId).toBe("drivein");
    const st = stateOf(host);
    for (const it of st.items.values()) {
      const d = MAPS.drivein!;
      expect([...d.lootSpawns, ...d.partSpawns].some((s) => dist2d(s.x, s.z, it.x, it.z) < 0.6), it.defId).toBe(true);
    }
    host.room.leave();
    guest.room.leave();
  }, 30000);

  it("a room can be created directly on another site", async () => {
    const bot = await joinBot(h, "SiteOpener", { map: "drivein" });
    await waitFor("player synced", () => stateOf(bot).players.get(bot.sid) !== undefined);
    expect(stateOf(bot).mapId).toBe("drivein");
    expect(stateOf(bot).nextMapId).toBe("drivein");
    bot.room.leave();
    // an unknown id falls back to the motel instead of throwing
    const fallback = await joinBot(h, "BadSite", { map: "atlantis" });
    await waitFor("fallback synced", () => stateOf(fallback).players.get(fallback.sid) !== undefined);
    expect(stateOf(fallback).mapId).toBe("motel");
    fallback.room.leave();
  }, 20000);
});

// keep the MapDef type referenced for the helper below
export type { MapDef };
