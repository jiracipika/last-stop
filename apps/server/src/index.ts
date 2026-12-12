// The WebSocket transport multiplexes matchmaking and health routes on one
// HTTP handler. Register health routes through its Express callback so the
// production bundle does not depend on Express's function name for routing.
import { networkInterfaces } from "node:os";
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

function lanAddresses(): string[] {
  let interfaces: ReturnType<typeof networkInterfaces>;
  try {
    interfaces = networkInterfaces();
  } catch {
    // Some hosts restrict interface enumeration. Room codes still work by IP.
    return [];
  }
  const addresses = Object.values(interfaces).flatMap(entries => entries ?? []);
  return [...new Set(addresses.filter(entry =>
    entry.family === "IPv4" && !entry.internal &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(entry.address) &&
    (HOST === "0.0.0.0" || HOST === entry.address)
  ).map(entry => `http://${entry.address}:${PORT}`))];
}

const gameServer = defineServer({
  transport: new WebSocketTransport(),
  express(app) {
    if (webRoot) {
      app.get("/lan-addresses", (req, res) => {
        const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
        res.set("Cache-Control", "no-store").json(local ? lanAddresses() : []);
      });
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
  if (webRoot) {
    console.log(`Host a Wi-Fi game at http://localhost:${PORT}`);
    for (const url of lanAddresses()) console.log(`Crew on the same Wi-Fi can open ${url}`);
  }
  console.log(`[last-stop] game server listening on ws://${HOST}:${PORT}`);
});
