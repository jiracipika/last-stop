import { QUICK_MESSAGES } from "@last-stop/shared";
import type { GameEvent, RPlayer, World } from "./world.js";

export function handleAction(
  w: World,
  p: RPlayer,
  data: Record<string, unknown>,
  rateOk: (kind: string, minGap: number) => boolean,
  emit: (event: GameEvent) => void,
  setPublicCrewPrivate?: (isPrivate: boolean) => void,
): void {
  const kind = String(data.k ?? "");
  switch (kind) {
    case "gear": {
      const gear = data.gear;
      if (w.phase !== "lobby" || (gear !== 0 && gear !== 1 && gear !== 2)) return;
      if (gear && [...w.players.values()].some(other => other.sid !== p.sid && other.gear)) return;
      p.gear = gear;
      w.syncPlayerSchema(p, true);
      return;
    }
    case "profile": {
      if (w.phase !== "lobby" && w.phase !== "results") return;
      // 0.15s: a wardrobe click-spree (color, then hat, then nick) must
      // land — each edit is a validated lobby-only schema write
      if (!rateOk("profile", 0.15)) return;
      const nick = typeof data.nick === "string" ? data.nick.slice(0, 16).trim() : p.nick;
      if (nick) p.nick = nick;
      if (typeof data.color === "number" && data.color >= 0 && data.color < 8) {
        const used = new Set([...w.players.values()].filter((o) => o.sid !== p.sid).map((o) => o.color));
        if (!used.has(data.color)) p.color = data.color;
      }
      if (typeof data.hat === "number" && data.hat >= 0 && data.hat <= 4) p.hat = data.hat;
      w.syncPlayerSchema(p, true);
      emit({ t: "profile", sid: p.sid, nick: p.nick, color: p.color, hat: p.hat });
      return;
    }
    case "ready": {
      if (w.phase !== "lobby") return;
      p.ready = !p.ready;
      return;
    }
    case "map": {
      // host picks the next site from the crew room
      if (w.phase !== "lobby" || !p.host) return;
      if (!rateOk("map", 0.4)) return;
      if (typeof data.id === "string") w.setNextMap(data.id);
      return;
    }
    case "start": {
      if (w.phase !== "lobby" || !p.host) return;
      const all = [...w.players.values()];
      // a solo run clocks in without the ready-up dance (there is nobody to wait for)
      if (!w.soloRun && !all.every((o) => o.connected && o.ready)) return;
      setPublicCrewPrivate?.(true);
      w.startMission();
      return;
    }
    case "replay": {
      if (w.phase !== "results") return;
      if (!rateOk("replay", 3)) return;
      // solo: a cleared round rolls into the next one; a finished run (or a
      // co-op shift) drops back at the gas stop
      if (!w.nextRound()) {
        w.returnToLobby();
        setPublicCrewPrivate?.(false);
      }
      return;
    }
    case "lobby": {
      // solo: after a cleared round, swing by the gas stop before the next
      // one instead of rolling straight in (keeps the run's ladder)
      if (w.phase !== "results" || !w.soloRun) return;
      if (!rateOk("lobby", 3)) return;
      w.returnToLobby();
      return;
    }
    case "grab": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("grab", 0.1)) return;
      const id = typeof data.id === "string" ? data.id : "";
      w.tryGrab(p, id);
      return;
    }
    case "grabSlot": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("grabSlot", 0.15)) return;
      const id = typeof data.id === "string" ? data.id : "";
      w.tryStow(p, id);
      return;
    }
    case "slot": {
      if (typeof data.i !== "number") return;
      if (!rateOk("slot", 0.08)) return;
      w.selectSlot(p, Math.max(0, Math.min(2, Math.round(data.i))));
      return;
    }
    case "dropSlot": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("dropSlot", 0.3)) return;
      w.dropSlot(p);
      return;
    }
    case "storeSlot": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("storeSlot", 0.3)) return;
      w.storeSlot(p);
      return;
    }
    case "shop": {
      if (w.phase !== "lobby") return;
      if (!rateOk("shop", 0.4)) return;
      const item = typeof data.item === "string" ? data.item : "";
      w.tryBuy(p, item);
      return;
    }
    case "release": {
      if (!rateOk("release", 0.1)) return;
      w.tryRelease(p, data.thrown === true);
      return;
    }
    case "door": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("door", 0.3)) return;
      const id = typeof data.id === "string" ? data.id : "";
      w.toggleDoor(p, id);
      return;
    }
    case "hide": {
      if (data.out === true) {
        if (!rateOk("hideOut", 0.3)) return;
        w.exitHide(p);
      } else {
        if (!rateOk("hideIn", 0.6)) return;
        if (typeof data.spot === "string") w.tryHide(p, data.spot);
      }
      return;
    }
    case "flashlight": {
      if (!rateOk("flashlight", 0.2)) return;
      w.toggleFlashlight(p);
      return;
    }
    case "vanDoors": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("vanDoors", 0.4)) return;
      w.toggleVanDoors(p);
      return;
    }
    case "vanLights": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("vanLights", 0.4)) return;
      w.toggleVanLights(p);
      return;
    }
    case "horn": {
      if (!rateOk("horn", 1.2)) return;
      w.horn(p);
      return;
    }
    case "enterVan": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("enterVan", 0.5)) return;
      w.tryEnterVan(p, data.driver === true);
      return;
    }
    case "enterCart": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("enterCart", 0.5)) return;
      w.tryEnterCart(p, data.driver === true);
      return;
    }
    case "exitVan": {
      if (!rateOk("exitVan", 0.5)) return;
      // handles whichever vehicle the player is seated in (van or cart)
      w.exitSeat(p);
      return;
    }
    case "liftBody": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("liftBody", 0.6)) return;
      const sid = typeof data.sid === "string" ? data.sid : "";
      w.tryLiftBody(p, sid);
      return;
    }
    case "dropBody": {
      if (!rateOk("dropBody", 0.4)) return;
      if (p.carryBody) w.dropBody(p);
      return;
    }
    case "loadBody": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("loadBody", 0.5)) return;
      w.loadBody(p);
      return;
    }
    case "straps": {
      if (w.phase === "results" || w.phase === "lobby") return;
      if (!rateOk("straps", 0.5)) return;
      w.toggleStraps(p);
      return;
    }
    case "ping3d": {
      if (!rateOk("ping3d", 1.2)) return;
      if (typeof data.x !== "number" || typeof data.z !== "number") return;
      const k = typeof data.kind === "string" ? data.kind : "ping";
      const x = Math.max(-70, Math.min(34, data.x));
      const z = Math.max(-26, Math.min(26, data.z));
      w.pushMarker("ping", k, x, 1.2, z, p.sid);
      emit({ t: "ping3d", x, z, kind: k, by: p.sid });
      return;
    }
    case "quick": {
      if (!rateOk("quick", 1.5)) return;
      const idx = typeof data.i === "number" ? Math.round(data.i) : -1;
      const msg = QUICK_MESSAGES[idx];
      if (!msg) return;
      w.pushMarker("quick", msg.label, p.body.x, 1.6, p.body.z, p.sid);
      emit({ t: "quick", msg: msg.label, sid: p.sid, x: p.body.x, z: p.body.z });
      return;
    }
    default:
      return;
  }
}
