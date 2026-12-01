// Room-code collisions: a second room with the same LS<CODE> id must fail
// loudly (the client retries with a fresh code), never silently duplicate.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@colyseus/sdk";
import { RoomState } from "@last-stop/shared";
import { bootServer, waitFor, sleep, type Harness } from "./helpers.js";

let h: Harness;

beforeAll(async () => {
  h = await bootServer();
});

afterAll(async () => {
  await h.close();
});

describe("room codes", () => {
  it("matches public crews together and skips a crew after departure", async () => {
    const client = new Client(h.url);
    const invite = await client.create("game", { code: "PRVAT" }, RoomState);
    const quick = (code: string) => new Client(h.url).joinOrCreate("publicCrew", { code, quick: true }, RoomState);
    const host = await quick("PUBAA");
    const mate = await quick("PUBBB");
    expect(host.roomId).toBe("LSPUBAA");
    expect(mate.roomId).toBe(host.roomId);
    host.send("act", { k: "ready" });
    mate.send("act", { k: "ready" });
    await waitFor("crew ready", () => host.state.players.size === 2 && [...host.state.players.values()].every(p => p.ready));
    host.send("act", { k: "start" });
    await waitFor("crew departed", () => host.state.phase !== "lobby");
    const next = await quick("PUBCC");
    expect(next.roomId).toBe("LSPUBCC");
    await Promise.all([invite.leave(), host.leave(), mate.leave(), next.leave()]);
  });

  it("rejects a duplicate code instead of creating two rooms with the same id", async () => {
    const a = new Client(h.url);
    const first = await a.create("game", { nick: "A", code: "ZZZZZ" }, RoomState);
    expect(first.roomId).toBe("LSZZZZZ");

    const b = new Client(h.url);
    let duplicateAccepted = false;
    let err = "";
    try {
      await b.create("game", { nick: "B", code: "ZZZZZ" }, RoomState);
      duplicateAccepted = true;
    } catch (e) {
      err = String(e);
    }
    // either outcome must not produce a silently ambiguous room: if the
    // duplicate was accepted, both rooms share an id and joins are a coin
    // flip — that is a bug.
    expect(duplicateAccepted).toBe(false);
    expect(err).toBeTruthy();
    first.leave();
    await sleep(200);
  }, 20000);
});
