# LAST STOP

| Environment | Link |
|---|---|
| 🚀 **Production** | <https://laststopgame.vercel.app> |
| 🔧 **Staging** | <https://laststopstaging.vercel.app> |
| 🧪 **Beta** | <https://laststopbeta.vercel.app> |
| 📦 **Source** | <https://github.com/jiracipika/last-stop> |

**A 1–4 player online co-op horror-comedy shift — or a solo run of escalating rounds.** Your crew's
recovery van died on the night shift. Haul the valuables out, find a distributor cap, fix the van,
and drive out before The Caretaker decides you're part of the inventory.

Inspired by the *feeling* of R.E.P.O., RV There Yet?, and Lethal Company — all mechanics, art,
audio, characters, and code here are original. Everything is procedural: no asset packs, no
downloads, no image generation.

---

## Quick start (local)

```bash
# from the repo root (Node 20+, pnpm 9+; corepack enable gives you pnpm)
pnpm install

# terminal 1 — the authoritative game server (port 2567)
pnpm dev:server

# terminal 2 — the web client (port 5173)
pnpm dev:web
```

## Host a crew on your computer

With Node.js and pnpm installed, run these commands from the repository root:

```bash
pnpm install
pnpm host
```

Open <http://localhost:2567> and choose **Host a Wi-Fi game**. The lobby lists private network addresses. Pick the one matching your Wi-Fi adapter if several appear. The game page and
the room server share the same address. Keep the terminal open during the session.
On the same network, friends open `http://<host LAN IP>:2567` and enter your room
code. The host lobby builds the invite link using that address. Friends open the link and select **Join crew**. Allow the game through the host firewall on the private network if prompted. Guest Wi-Fi with client isolation blocks direct connections. For friends outside your network, use a
reachable HTTPS address with WebSocket support or a private VPN shared by the crew.

For a single-player run, choose **Play solo locally** on the title screen. Once the
game page and solo code have loaded, the browser runs the simulation without a game
server. Progress through the run is tied to the open tab. The local simulation keeps
wall-clock time however slow the frame rate gets, reads input on every frame, and renders
the van one tick (33 ms) behind its sim instead of the network's 120 ms
(`apps/web/src/game/localTiming.ts`).

## Live links

All three environments are in the table at the top of this README. Staging and Beta point at
preview deployments (SSO protection is disabled on this project so previews are public).
Deployments are CLI-driven (`vercel deploy --project laststopgame --prod`); pushing to GitHub
does not auto-deploy.

The deployed client needs the separate game server to create or join a crew. The standard
Vercel game domains use the public Funnel endpoint by default. See *Hosting* to check the
server or configure a different endpoint.

Open <http://localhost:5173>. One player picks a name/color and **Start a new shift**; the others
enter the 5-letter code (or the invite link `?room=CODE`). Ready up, the host picks the site,
host starts. A one-person crew works the same way (heavy items get lighter and quota scales
down). **Solo run** is the single-player mode: no lobby dance, round after round — see below.

### Tests

```bash
pnpm test          # server suite: site integrity, lobby, carrying, mission arcs, solo run, anti-cheat
pnpm typecheck     # tsc across all packages
pnpm build         # vite web build + esbuild server bundle
pnpm e2e           # Playwright: two real browsers, one room, join-by-code, full start flow, solo run
```

---

## Controls

| Input | On foot | Driving |
|---|---|---|
| WASD | move | throttle / steer |
| Mouse | look | look |
| Shift | sprint (stamina) | — |
| E | stow loot into the pack; interact: doors, van doors, straps, seats, **hide in the junkers**, load pack at the open van rear; **carry a fallen teammate's body** / load it into the van; **hold** to revive teammate / install part | exit (when stopped) |
| Left mouse | haul cargo in your hands (heavy two-handle loot needs it) / release | — |
| Right mouse (hold) | stabilize carried item (halves impact damage) | — |
| F | flashlight (must be bought at the gas station) | — |
| Q | ping (contextual marker at crosshair target) | — |
| G | drop/throw carried item, drop the selected pack item, or set down a carried body | — |
| 1 / 2 / 3 | select pack slot 1/2/3 | — |
| Z / X / C | quick chat: HELP CARRY / ENEMY HERE / BACK TO VAN | — |
| H | — | horn (a big, deliberate noise) |
| Space | jump | handbrake |
| Esc | pause + settings (releases mouse) | same |

Settings: mouse sensitivity, volume, quality (low/medium/high), head-bob toggle, camera-shake
toggle — plus an **accessibility** section (Esc → pause): **caption sound cues** renders critical
noises as text (door bangs, the spotted sting, going down), **reduce flashes** softens the storm
lightning to a steady glow and damps the damage pulse, and **colorblind-safe colors** swaps the
8-way crew palette for one distinguishable under every common color-vision deficiency (HUD dots,
roster, results table, title swatches and the 3D suits all follow it). Desktop-only: a notice is
shown on touch layouts.

## The shift (mission loop)

1. Crew room: create/join by code, pick name + uniform color, ready up — and make your stop at the
   **gas station** (south-west corner): a $10 personal allowance buys a **truck-stop coffee**
   ($4, faster stamina regen all shift) or the **torchlight flashlight** ($7, arms your F key —
   it matters on BLACKOUT nights). One of each per stop; the allowance restocks after every shift.
   The host also picks **tonight's site** (Switch site); the lot behind the panel swaps at once.
2. Briefing (5 s): three random modifiers are announced — over the van already parked on the old
   road, because the shift now opens with the **drive-in course**.
3. **Drive-in (~20 s)**: the whole crew rides in the van, **one random member at the wheel**.
   Thread the **three checkpoint gates** east along the road, through the lot gate, and park at
   the ring by the usual spot — the shift clock only starts when the van stops (and the
   distributor cap promptly gives out, which is why you need a new one). Whoever is holding the
   wheel at park becomes the **exit driver**. A dropped driver is replaced by the next rider; if
   nobody drives for 45 s the van brings itself in (nobody can grief-lock a lobby).
4. Scavenge (12 min base): grab valuables, haul them to the van's rear loading zone, find the
   **distributor cap** and install it at the engine (hold E, 3 s). Small loot (weight ≤ 2) can
   also be **stowed in your 3-slot pack** with E — hands-free, no slow-down, load it at the open
   van rear; heavy two-handle cargo only travels in your hands. The crew's **golf cart** parks by
   the gas pumps from shift start: two seats, no repair needed, quiet-ish — The Caretaker can
   still hear it whine. It cannot leave the lot; only the van ends the shift.
5. Meet the salvage quota **and** install the part → the west gate opens, phase becomes **GET OUT**.
6. Everyone boards (rear doors: shotgun seats; driver door: the wheel). Driving asks for a
   confirming second press if living teammates are still outside — but **the van will not leave
   without the exit driver**: downed, the crew must stabilize them; dead, they must **carry the
   body home** (E to lift, E at the open rear doors to load it). No abandon-press gets past that.
7. Drive west through the gate. Crossing the finish line wins — anyone not aboard is left behind
   (a recovered body rides out with the crew and is listed as *brought home* on the report).
8. Shared debrief: salvage vs quota, cargo damage, per-crew stats, **Loudest Employee**,
   **Most Expensive Mistake**, top hauler, rescuer of the night. One click to run it back
   (same room → gas stop → ready up → fresh seed).

Failure states are explicit: **timeout** (shift ran out), **wipe** (everyone down), or winning
without the quota is impossible — the gate needs both. Downed players bleed out in 60 s unless a
teammate holds E for 5 s. Dead players spectate (button cycles teammates) — but their body stays
on the lot, and hauling it is slow, loud and worth it.

### Recovery sites

Two sites share one lot envelope (same fence line, west gate, old road and drive-in course), so
the van, the cart, the clock and the escape never change — everything inside the fence does.
Doors, hiding spots, the nav graph The Caretaker walks, loot spawns and the light plot are data
(`packages/shared/src/map.ts` + `map-*.ts`); `validateMap()` checks each site's nav edges against
walls *and* props, loot reachability, the drive-in approach and the gate lanes on every test run.

- **Pale Lantern Motel** — the original: front rooms off a walkway, a reel-to-reel corridor,
  laundry / maintenance / boiler / storage behind it, the repair garage east, two junker sedans
  and the passage dumpster to hide in.
- **Starlite Drive-In** — a dead outdoor theater. A 7.5 m screen tower across the north-west with
  a dead lane behind it, a parking field of speaker poles and stalls, a snack-bar block (snack
  bar, kitchen, storeroom; reel corridor; projection booth, office, cold store), a generator
  shed on the service yard, a playground, and an impound pen in the south-east. Hiding spots: the
  station wagon's cabin, the pickup's bed, the pen sedan's trunk, the yard dumpster.

In a co-op room the host picks the site in the crew room. A solo run rotates sites every round.

### Solo run

**Solo run** on the title opens a sealed one-seat room and chains rounds (each round is one
shift):

- **Clock in** from the crew room — no ready-up. Round 1 is the plain solo shift.
- **Clear a round** (escape with the quota) → its salvage is **banked**, the round counter steps
  up, and the next round is dealt on the **other site** with: quota ×1.10 per round cleared
  (cap ×1.6), the shift clock −20 s per round (floor 8:00), The Caretaker +4% speed per round
  (cap +20%), and a looser cap on how nasty the three modifiers may stack.
- **Next round** rolls straight in; **Gas stop first** detours through the crew room to spend the
  restocked allowance (the torchlight, once bought, is yours for the whole run).
- **A wipe or a timeout ends the run.** The debrief becomes the run report — rounds cleared,
  total banked — and your deepest run is kept in the personnel file.

The ladder lives in `SOLO` (`packages/shared/src/mission.ts`): pure functions, pinned by tests.

### Cargo

- Small valuables: one hand, one carrier.
- Heavy valuables (vending machine, arcade cabinet, chest freezer, fish tank, grandfather clock…):
  two handles. Alone you crawl; with a partner you both walk nearly normal. Stray past the leash
  and it *slips* (loudly).
- Fragile cargo loses value on hard impacts (never below 10% — every seed stays completable).
  Right-mouse stabilizing halves the damage.
- Noisy cargo (service bell, wind chimes — or the CURSED BELLS modifier) rings while moving and
  pulls The Caretaker toward you.
- Cargo left unstrapped in the van takes damage from escape-route bumps. Strap rail is by the
  rear doors.

### The Caretaker

One enemy, a readable finite-state machine: **patrol** (nav-graph loops with detours) →
**investigate** (any loud noise: sprinting, drops, doors, horn, bells, headlights) → **chase**
(line of sight, ~15 m, 100° cone, never through walls/closed doors) → **windup** (0.85 s
telegraph: arms up, lantern flares red) → strike (65 dmg) → **recover**. Break line of sight and
stay quiet for ~3.5 s and it goes back to searching. Closed doors stop it — it forces them in
~2.6 s, +2 s per crew member standing near the door. *Hold the door* is a real tactic.
Escalation at 5:00 (+15% speed, +20% hearing) and 9:00 (+30%, hunt pulses toward living players).

### Modifiers (3 of 5 per seed)

BLACKOUT · EGGSHELL CONTRACT (fragile ×2) · LIGHT SLEEPER (noise ×1.4) · SHORT SHIFT (−90 s) ·
CURSED BELLS (all cargo rattles)

---

## Architecture

```
apps/web       Vite + React shell, three.js renderer, prediction/input/audio (TypeScript)
apps/server    Colyseus room, fixed 30 Hz authoritative sim, express health endpoint
packages/shared  map data, item catalog, mission config, deterministic step functions,
                Colyseus schema (shared by server + client)
e2e/           Playwright browser tests
```

- **Server-authoritative everything**: positions, items, grabs, damage, enemy AI, van, mission
  progression, results. Clients send *inputs* (clamped, flood-limited — >90 msg/s gets you
  kicked), never positions. Interactions are range- and line-of-sight-checked server-side.
- **Fixed timestep + prediction**: the server steps the shared sim at 30 Hz; the client runs the
  *same* step code locally for its own player and reconciles against `inputSeq` acks (snap past
  0.6 m error, blend below). Other entities smooth toward authoritative patches (12 Hz approach).
  In local solo the sim ticks inside the frame loop instead, so the predictor is glued to it
  tick by tick (`LocalSolo.track` + `Predictor.adopt`) — no acks to wait for.
- **Physics**: a custom deterministic kinematic sim (shared package) — bounded velocities, capped
  forces, AABB collision, no rigid-body chaos. Rapier was considered and deliberately skipped:
  determinism + Node deployability + prediction parity matter more here than ragdoll energy
  (extension point for later, see PROGRESS.md).
- **Networking**: Colyseus 0.18 (schema v5 binary delta patches at 20 Hz) over plain `ws`.
  Private rooms by 5-letter code (`LS<CODE>` room ids), max 4 players (5th is rejected),
  reconnection with a 20 s seat-hold, carried items released safely on drop, host transfer when
  the host leaves, empty rooms auto-dispose.
- **Grab atomicity**: handles are assigned server-side in a single synchronous check — two
  clients grabbing the same handle in the same tick cannot both win (covered by tests).
- **Audio**: 100% synthesized WebAudio (oscillators + noise buffers): footsteps, glass, bells,
  engine, horn, door bangs, chase drone, heartbeat, results jingle. Unlocked on first click.

## Hosting

### Public endpoints

- **Play:** <https://laststopgame.vercel.app> — frontend on Vercel, authoritative game server
  running on the home box (`rs-server`) behind **Tailscale Funnel**
  (`wss://rs-server.tail617f4d.ts.net`, loopback-only bind, no open router ports). Verified
  end-to-end from an off-network vantage: two browsers created/joined a room by code and started
  a mission through the public path (`e2e/tests/prod-check.ts`).
- **Source (GitHub, private):** <https://github.com/jiracipika/last-stop>
- A duplicate Vercel project `last-stop` (<https://last-stop-beta.vercel.app>) exists from an
  earlier CLI mishap; safe to delete in the dashboard.

### Operating the public server (on `rs-server`)

Check the local game server and the public Funnel separately when matchmaking fails.
If the local health check fails, check `/tmp/last-stop-server.log` and restart the supervisor.
If local health passes and the public endpoint fails, check that Funnel is active and targets
`http://127.0.0.1:2567`.

```bash
systemctl --user status last-stop-server   # supervised, restarts, starts on boot
journalctl --user -u last-stop-server -n 50
tailscale funnel status
curl -fsS --max-time 10 https://rs-server.tail617f4d.ts.net/health
# capacity: LS_MAX_ROOMS (default 4 rooms x 4 players); ~8 players ~= 1.3 Mbps
```

The server runs as a systemd **user** service (`~/.config/systemd/user/last-stop-server.service`,
`Restart=always`, enabled; boot start needs `loginctl enable-linger`, which is on). Before
2026-11-26 it ran under `scripts/serve.sh`, a plain restart loop that did not come back after a
reboot — that outage is why matchmaking failed on the public build. `serve.sh` is kept for ad-hoc
runs only (stop the service first; both bind 127.0.0.1:2567).

Ops notes: the game server is unaudited code behind mitigations (loopback bind, room cap, rate
limits, flood kicks); Funnel adds modest latency — fine for co-op. One host-level gotcha is baked
into the runbook: the esbuild bundle breaks Colyseus's matchmake routes (run via tsx). Colyseus
reflects the request Origin on every route (`access-control-allow-origin`), so no `cors()`
middleware is needed — adding one duplicates the headers.

Checking from a machine that is itself on the tailnet: Chrome classifies the Funnel hostname as
a *local* address space there and blocks the fetch ("Permission was denied … `local` address
space"). That is the test machine, not the deployment; grant the browser tab local-network
access or test from off-network (`e2e/tests/prod-check.ts`).

### Frontend → Vercel (done)

The web app is a static Vite bundle. The repo-root `vercel.json` configures the monorepo build
(`pnpm --filter @last-stop/web build` → `apps/web/dist`). Deploys are CLI-based
(`vercel deploy --project laststopgame --prod`); pushing to GitHub does **not** auto-deploy. To
point the client at a game server, set the env var on the Vercel project and redeploy:

```
VITE_GAME_SERVER_URL=wss://<your-game-server-host>
```

Note for pnpm 12 on Vercel: dependency build scripts (esbuild, msgpackr-extract) must be allowed
with explicit `--allow-build` flags in `installCommand` — the workspace-file allowlist alone is
ignored under CI.

### Game server → a persistent Node host (NOT Vercel)

Vercel's own WebSocket docs (checked 2026-11-05) are unambiguous about why the authoritative
server can't live there:

> "WebSocket connections close when a Vercel Function reaches its maximum duration."
> "New WebSocket connections are not guaranteed to reach the same Vercel Function instance. …
> Store durable state, presence, counters, **rooms**, and pub/sub coordination in an external
> data store instead of relying on in-memory variables."

A 10–15 minute mission outlives the Hobby hard cap (300 s; 800 s GA / 30-min beta on Pro), rooms
must live in-process, and this project explicitly keeps high-frequency sim state **out** of
databases. So: any long-lived Node host — Docker image provided (`apps/server/Dockerfile`,
includes a `/health` endpoint and healthcheck).

```bash
# build & run locally
docker build -f apps/server/Dockerfile -t last-stop-server .
docker run -p 2567:2567 last-stop-server

# fly.io example
fly launch --dockerfile apps/server/Dockerfile --name last-stop-server
fly deploy
# then point the frontend at wss://last-stop-server.fly.dev
```

Use `wss://` in production (Fly/Railway/Render terminate TLS for you). No backend secrets reach
the frontend — the only env var the client takes is the public server URL.

---

## What's tested (actually run, not claimed)

- `pnpm test` — **28/28 passing**: map integrity (every nav edge clear of walls, spawns outside
  colliders, gate lanes drivable); lobby (create/join, 5th player rejected, ready-gating,
  mid-mission joins rejected, **duplicate room codes rejected**); carrying (simultaneous grab →
  exactly one holder, two-handle heavy with independent release, delivery credited exactly once,
  leave-while-carrying drops the item safely, out-of-range and far van interactions rejected);
  mission arcs (**full WIN: deliver → install → gate → drive → results → replay resets all
  state**, timeout loss, wipe, revive, Caretaker FSM: noise → investigate, sight → chase →
  windup → downed); anti-cheat (no teleporting via input, no score tampering via messages, flood
  → disconnect); **reconnection** (drop → token reconnect restores session/position/stats; 20 s
  grace expiry removes the seat and invalidates the token; **a solo player's brief disconnect
  does not wipe the mission during grace**); **enemy over real sockets** (chase → down →
  teammate revive, replicated to both clients); **4-crew cooperative WIN** (two bots carry a
  heavy on two handles, a third installs the part, all four board and drive out, and all four
  clients report the same results).
- `pnpm e2e` — **4/4 passing** (headless Chromium): two real browser contexts join one room by
  code, ready, start, both reach the mission HUD with cross-referenced teammate panels; bogus
  join code fails with feedback; **real keyboard input drives the player through prediction +
  server** (WASD movement, flashlight toggle, ping markers in replicated state); **a forced
  socket drop heals through the SDK's auto-reconnect** with the same session and working
  movement afterwards. Screenshot probes confirmed a lit, populated 3D scene (analysis in
  `shots/`). An FPS probe (`e2e/tests/probe-fps.ts`) samples ~15–20 fps under SwiftShader
  software rendering — a regression floor, not a hardware claim.
- `pnpm build` + `pnpm typecheck` — clean across all three packages; the bundled server
  (`dist/index.mjs`) boots and serves `/health`.

Not yet verified (honest list): sustained 4-player sessions over a real network (the netcode is
tested via 4 local sockets + 2 real browsers, not WAN latency), frame-rate on integrated GPUs
other than the one measured (Intel UHD 630, headless Chromium with hardware GL, 1600×1200:
46 fps on Low, 24 Medium, 21 High — measure on yours), and the million little feel-tuning passes
only humans can do.

A browser whose WebGL runs in **software** — a remote-desktop session without GPU access, or
headless Chromium — renders local solo at 1–3 fps at 1280×800 whatever the preset (measured
1.2–3.1 fps on 2026-12-20; the ~15–20 fps SwiftShader figure above dates from 2026-11-05,
before the night-grade art). The local sim still keeps real time there, but no code fix makes a
CPU renderer fast: the browser needs hardware GL. On such a machine `pnpm e2e` also fails
the two `overhaul.spec.ts` walks — that test walker re-aims once per frame; they pass with
hardware GL. To see what yours uses, open the console on the game page and read the renderer:

```js
const gl = document.createElement("canvas").getContext("webgl2");
const d = gl.getExtension("WEBGL_debug_renderer_info");
gl.getParameter(d.UNMASKED_RENDERER_WEBGL); // "llvmpipe" / "SwiftShader" = software
```

## Known limitations / next steps

See `PROGRESS.md` for the running list — headline items: proximity voice chat, more maps,
controller support, and a WebGL-landing page for sharing rooms.

## License

All original work. © 2026 — do what you like privately; ask before anything commercial.

