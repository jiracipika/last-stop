// GameRoom: Colyseus lifecycle + message validation around the authoritative
// World simulation. Runs a fixed 30 Hz tick, patches state at 30 Hz.

import { Room, Client, defineRoom, matchMaker } from "@colyseus/core";
import { TICK_DT, PATCH_MS, MISSION, TICK_HZ } from "@last-stop/shared";
import { World } from "../sim/world.js";
import { handleAction } from "../sim/actions.js";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Live rooms in this process — public hosting needs a hard cap so room
 * creation can't be spammed into memory pressure. */
const liveRooms = new Set<GameRoom>();
const maxRooms = (): number => Number(process.env.LS_MAX_ROOMS ?? 4);

interface Limiter {
  last: number;
  minGap: number; // seconds
}

export class GameRoom extends Room {
  override maxClients: number = MISSION.MAX_PLAYERS;
  world!: World;
  limitters = new Map<string, Map<string, Limiter>>();
  inputFlood = new Map<string, { windowStart: number; count: number }>();

  override async onCreate(_options: Record<string, unknown>): Promise<void> {
    // Resolve code collisions before allocating the world or using a room slot.
    const code = _options.code;
    if (typeof code === "string" && /^[A-Z0-9]{5}$/.test(code)) {
      const roomId = `LS${code}`;
      const taken = await matchMaker.driver.findByIds([roomId]);
      if (taken.size > 0 || [...liveRooms].some((room) => room.roomId === roomId)) {
        throw new Error(`Room code ${code} already exists`);
      }
      this.roomId = roomId;
    }
    if (liveRooms.size >= maxRooms()) {
      throw new Error("Server is at capacity — try again in a few minutes");
    }
    this.world = new World(typeof _options.map === "string" ? _options.map : undefined);
    // SOLO RUN: one player chaining rounds. The room is sealed to its owner —
    // a second seat is refused by maxClients, so nobody can wander into a run.
    if (this.roomName !== "publicCrew" && _options.solo === true) {
      this.maxClients = 1;
      this.world.soloRun = true;
    }
    // Production rooms always run the drive-in course (crew boards the van on
    // the old road, one random driver threads three gates in). The vitest
    // harness and the e2e server set LS_TEST_MODE, where rooms default to the
    // classic scavenge start and opt in via the testArrive create option.
    this.world.arriveEnabled = process.env.LS_TEST_MODE !== "1";
    this.state = this.world.state as never;
    // Test-only knobs (CI speed). Gated by server env so a hostile client
    // cannot shorten timers or lower quotas on a production server.
    if (process.env.LS_TEST_MODE === "1") {
      const q = Number(_options.testQuota);
      const s = Number(_options.testSeconds);
      if (Number.isFinite(q) && q >= 0) this.world.testQuota = q;
      if (Number.isFinite(s) && s > 0) this.world.testSeconds = s;
      // deterministic enemy placement for integration tests
      const ex = Number(_options.testEnemyX);
      const ez = Number(_options.testEnemyZ);
      if (Number.isFinite(ex) && Number.isFinite(ez)) this.world.testEnemyAt = { x: ex, z: ez };
      if (_options.testFreezeEnemyAfterDown === true) this.world.testFreezeEnemyAfterDown = true;
      // test knob: the next mission start jumps straight to the escape phase
      // (part installed, gate open) for compass/aim testing
      if (_options.testAt === "escape") this.world.testAtEscape = true;
      // test knob: spawn a toolbox beside the van for stow/pack probes
      if (_options.testItemAt === true) this.world.testItemAt = true;
      // e2e opts IN to the drive-in course per room (the test server defaults
      // it off so the rest of the suite keeps the direct scavenge start)
      if (_options.testArrive === true) this.world.arriveEnabled = true;
      // test knob: start the solo ladder at a given round (skips the earlier rungs)
      const round = Number(_options.testRound);
      if (Number.isFinite(round) && round > 0) this.world.round = round;
    }
    this.setFixedTimestep(() => this.tick(), TICK_HZ);
    this.setPatchRate(PATCH_MS);
    this.autoDispose = true;
    this.onMessage("in", (client, data) => {
      const p = this.world.players.get(client.sessionId);
      if (!p || !p.connected) return;
      if (typeof data !== "object" || data === null) return;
      // Input frames are idempotent state snapshots: always apply, but flood
      // far beyond a normal 20-30 Hz sender and the client gets kicked.
      const now = this.clock.elapsedTime / 1000;
      let f = this.inputFlood.get(client.sessionId);
      if (!f) {
        f = { windowStart: now, count: 0 };
        this.inputFlood.set(client.sessionId, f);
      }
      if (now - f.windowStart > 2) {
        f.windowStart = now;
        f.count = 0;
      }
      f.count++;
      if (f.count > 180) {
        client.leave(4000);
        return;
      }
      this.world.setMoveInput(p, data as Record<string, unknown>);
    });

    this.onMessage("act", (client, data) => {
      const p = this.world.players.get(client.sessionId);
      if (!p || !p.connected || typeof data !== "object" || data === null) return;
      handleAction(
        this.world, p, data as Record<string, unknown>,
        (kind, minGap) => this.rateOk(client, kind, minGap),
        (event) => this.broadcast("ev", event),
        this.roomName === "publicCrew" ? (isPrivate) => { void this.setPrivate(isPrivate); } : undefined,
      );
    });

    this.onMessage("ping", (client, data) => {
      client.send("ev", { t: "pong", c: typeof data === "number" ? data : 0 });
    });
    liveRooms.add(this);
  }

  private rateOk(client: Client, kind: string, minGap: number): boolean {
    let m = this.limitters.get(client.sessionId);
    if (!m) {
      m = new Map();
      this.limitters.set(client.sessionId, m);
    }
    const now = this.clock.elapsedTime / 1000;
    const l = m.get(kind);
    if (!l) {
      m.set(kind, { last: now, minGap });
      return true;
    }
    if (now - l.last < l.minGap) return false;
    l.last = now;
    return true;
  }

  override async onJoin(client: Client, options: Record<string, unknown> | undefined): Promise<void> {
    const w = this.world;
    if (options?.quick && w.phase !== "lobby") throw new Error("Crew just departed");
    // seats: connected players + players inside the reconnect grace window
    const seated = [...w.players.values()].length;
    if (seated >= this.maxClients) {
      throw new Error("Room is full");
    }
    // late join: clock in mid-shift (briefing/arrive/scavenge/escape, pull-away included)
    const late = w.phase === "briefing" || w.phase === "arrive" || w.phase === "scavenge" || w.phase === "escape";
    const nick = typeof options?.nick === "string" && options.nick.trim()
      ? options.nick.trim().slice(0, 16)
      : `Rookie${Math.floor(Math.random() * 90 + 10)}`;
    const color = typeof options?.color === "number" ? Math.max(0, Math.min(7, Math.round(options.color))) : w.players.size % 8;
    const hat = typeof options?.hat === "number" ? Math.max(0, Math.min(4, Math.round(options.hat))) : 0;
    const host = w.players.size === 0;
    const p = w.addPlayer(client.sessionId, nick, color, host, hat, late);
    // during the drive-in a late joiner rides along in a free van seat; if the
    // van is full they wait on the road beside it (addPlayer's atVan spot)
    if (w.phase === "arrive" && !w.seatLateArrival(p)) {
      w.say(`${p.nick} clocked in late - wait by the road.`);
    }
    this.broadcast("ev", { t: "join", sid: client.sessionId, nick: p.nick });
    if (w.phase === "scavenge" || w.phase === "escape") {
      w.say(`${p.nick} clocked in late - get to work.`);
    }
  }

  override async onDrop(client: Client, _code?: number): Promise<void> {
    const w = this.world;
    const p = w.players.get(client.sessionId);
    if (!p) return;
    if (w.phase === "lobby" || w.phase === "results") {
      return; // onLeave finalizes immediately
    }
    // unexpected drop mid-mission: free their hands immediately, hold the seat
    p.connected = false;
    p.graceUntil = w.t + MISSION.RECONNECT_GRACE_S;
    w.releaseCarries(client.sessionId, "leave");
    this.broadcast("ev", { t: "dropConn", sid: client.sessionId });
    try {
      const re = await this.allowReconnection(client, MISSION.RECONNECT_GRACE_S);
      if (re) {
        p.connected = true;
        p.graceUntil = 0;
        this.broadcast("ev", { t: "rejoin", sid: client.sessionId });
      }
    } catch {
      /* grace expired; onLeave finalizes */
    }
  }

  override onReconnect?(client: Client): void {
    const p = this.world.players.get(client.sessionId);
    if (p) {
      p.connected = true;
      p.graceUntil = 0;
      this.broadcast("ev", { t: "rejoin", sid: client.sessionId });
    }
  }

  override async onLeave(client: Client, _code?: number): Promise<void> {
    this.world.removePlayer(client.sessionId);
    this.limitters.delete(client.sessionId);
    this.broadcast("ev", { t: "leave", sid: client.sessionId });
  }

  override onDispose(): void {
    liveRooms.delete(this);
  }

  private tick(): void {
    const w = this.world;
    w.step(TICK_DT);
    if (w.events.length) {
      const evs = w.events.slice();
      w.events.length = 0;
      for (const e of evs) this.broadcast("ev", e);
    }
  }
}

export default defineRoom(GameRoom);

