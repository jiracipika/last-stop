// The WebSocket transport multiplexes matchmaking and health routes on one
// HTTP handler. Register health routes through its Express callback so the
// production bundle does not depend on Express's function name for routing.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import express from "express";
import { defineServer, defineRoom, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { GameRoom } from "./rooms/GameRoom.js";

const PORT = Number(process.env.PORT ?? 2567);
const HOST = process.env.HOST ?? "0.0.0.0";

const webRoot = process.argv.includes("--serve-web") ? resolve("../web/dist") : null;
if (webRoot && !existsSync(resolve(webRoot, "index.html"))) {
  throw new Error("Web build missing. Run pnpm host from the repository root.");
}

const gameServer = defineServer({
  transport: new WebSocketTransport(),
  express(app) {
    if (webRoot) {
      app.use(express.static(webRoot));
    } else {
      app.get("/", (_req, res) => {
        res.json({ ok: true, game: "LAST STOP", version: "0.1.0" });
      });
    }
    app.get("/health", (_req, res) => {
      res.json({ ok: true, uptime: process.uptime(), rooms: Server.current ? "up" : "down" });
    });
  },
  rooms: {
    publicCrew: defineRoom(GameRoom),
    game: defineRoom(GameRoom),
  },
});

gameServer.listen(PORT, HOST).then(() => {
  console.log(`[last-stop] game server listening on ws://${HOST}:${PORT}`);
});
