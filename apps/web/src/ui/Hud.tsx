// In-mission HUD: vitals, quota/timer, scanner, teammates, prompts.
import React from "react";
import { crewHex } from "../game/palette.js";
import type { HudState } from "../game/store.js";
import { activeNet } from "../net.js";
import { AlertIcon, CoffeeIcon, VanIcon } from "./icons.js";

const fmtTime = (s: number): string => {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
};

export function Hud({
  hud,
  paused,
  onSpectateNext,
  reduceFlash = false,
}: {
  hud: HudState;
  paused: boolean;
  onSpectateNext: () => void;
  reduceFlash?: boolean;
}): React.ReactElement {
  const quotaPct = Math.min(100, hud.quota > 0 ? (hud.salvage / hud.quota) * 100 : 0);
  const danger = hud.phase !== "arrive" && hud.timer < 120;
  const quotaMet = hud.salvage >= hud.quota;
  const iDrive = hud.phase === "arrive" && hud.seat === 1;
  const directive = hud.phase === "arrive"
    ? (iDrive
      ? "You drew the wheel — thread the three gates, park at the ring."
      : `${hud.exitDriverNick || "The driver"} has the wheel — ride in.`)
    : hud.phase === "escape"
    ? (hud.seat > 0 ? "Head west. Bring everyone home." : "Return to the van. Time to leave.")
    : !hud.partInstalled && quotaMet ? "Find the distributor cap. Repair the van."
    : hud.partInstalled && quotaMet ? "Job complete. Regroup at the van."
    : hud.partInstalled ? `Load another $${Math.max(0, hud.quota - hud.salvage)} of salvage.`
    : "Recover valuables. Find the distributor cap.";
  const threat = hud.enemyDist < 12 && !hud.dead && !hud.downed
    ? hud.enemyAi === 3 ? "STRIKE INCOMING · back away"
    : hud.enemyAi === 5 ? "FORCING A DOOR · hold it or run"
    : hud.enemyAi === 2 ? "CHASE · break sight, then stay quiet"
    : null : null;

  // Damage bearing (store contract: radians, (-PI, PI], positive = source to
  // your right = clockwise, same convention as the escape compass).
  const dmgDir = hud.dmgDir;
  const dmgOn = dmgDir !== null && hud.damageFlash > 0;

  // Prompts may lead with a key tag ("[E] " / "[HOLD E] "); render the
  // bracketed prefix dimmer, remainder as-is.
  const close = hud.prompt.indexOf("]");
  const promptKey = hud.prompt.startsWith("[") && close > 0 ? hud.prompt.slice(0, close + 1) : null;

  // Am I the designated exit driver? (teammates list excludes the local
  // player, so the self-check goes through the live net session)
  const iAmExitDriver = activeNet != null && activeNet.sid === hud.exitDriver;

  // Nearest crew member able to stabilize the local player.
  const helper = hud.teammates.reduce<{ nick: string; dist: number } | null>((best, t) => {
    if (!t.connected || t.downed || t.dead) return best;
    return best === null || t.dist < best.dist ? { nick: t.nick, dist: t.dist } : best;
  }, null);

  // First-shift controls card: once per browser, on first scavenge entry.
  const [controlsOn, setControlsOn] = React.useState(false);
  const controlsArmedRef = React.useRef(false);
  React.useEffect(() => {
    if (hud.phase !== "scavenge" || controlsArmedRef.current) return;
    controlsArmedRef.current = true;
    try {
      if (window.localStorage.getItem("laststop.controlsSeen") === "1") return;
      window.localStorage.setItem("laststop.controlsSeen", "1");
    } catch {
      // storage blocked: still show once this session
    }
    setControlsOn(true);
    window.setTimeout(() => setControlsOn(false), 10000);
  }, [hud.phase]);

  // Escape-phase van compass: bearing + distance from the local player's
  // authoritative state (no predictor import). The engine's yaw convention is
  // forward = (sin yaw, cos yaw), but the camera's screen-right is world -X
  // at yaw 0 (right-handed three.js), so the signed SCREEN angle is
  // -(atan2(dx, dz) - yaw): positive = van to the right = clockwise CSS
  // rotation. Recomputed per store sample (~12 Hz) — no second rAF loop.
  let compass: { rot: number; dist: number } | null = null;
  if (hud.phase === "escape" && activeNet) {
    const st = activeNet.state;
    const me = st?.players.get(activeNet.sid);
    if (st && me && !me.dead) {
      const dx = st.van.x - me.x;
      const dz = st.van.z - me.z;
      const dist = Math.hypot(dx, dz);
      if (dist >= 4) {
        let rel = -(Math.atan2(dx, dz) - me.yaw);
        rel = Math.atan2(Math.sin(rel), Math.cos(rel)); // wrap to (-PI, PI]
        compass = { rot: rel, dist };
      }
    }
  }

  return (
    <div className="hud">
      <div className={`shift-directive ${hud.phase === "escape" ? "escape" : ""}`}>
        <span>
          {hud.phase === "arrive" ? "00 / DRIVE-IN" : hud.phase === "escape" ? "03 / CLOCK OUT" : quotaMet || hud.partInstalled ? "02 / FINISH THE JOB" : "01 / RECOVERY SHIFT"}
          {hud.solo && hud.round > 0 && <i className="round-tag"> · ROUND {hud.round}</i>}
        </span>
        <b>{directive}</b>
        <small>{hud.phase === "arrive"
          ? iDrive ? "W/S throttle · A/D steer · Space brake · the clock starts when we park"
            : "Hold tight · E hops out once we've parked"
          : hud.phase === "escape" ? "Driver: cab side · Passengers: open rear doors"
          : hud.carryBodyNick ? "Bodies ride the van: open rear doors, E to load"
          : hud.carrying ? "Open rear doors to load · RMB steadies fragile cargo"
          : "E stows small loot · LMB hauls cargo · Q marks a find"}
          {" · "}{hud.mapName}
        </small>
      </div>

      {/* drive-in course tracker: three gate pips + park note */}
      {hud.phase === "arrive" && (
        <div className="course-track" role="status">
          <span className="ct-label">{hud.courseAuto ? "AUTOPILOT" : "DRIVE-IN COURSE"}</span>
          <span className="ct-pips">
            {[0, 1, 2].map((i) => (
              <i key={i} className={hud.courseStage > i ? "on" : ""} />
            ))}
          </span>
          <span className="ct-note">
            {hud.courseStage >= 3 ? "PARK AT THE RING" : `GATE ${hud.courseStage + 1} OF 3`}
          </span>
        </div>
      )}

      {/* escape leave-gate: the van will not leave without the exit driver */}
      {hud.phase === "escape" && hud.exitBlock && (
        <div className="exit-block" role="alert">
          {hud.exitBlock === "down"
            ? <><AlertIcon /> {hud.exitDriverNick} (exit driver) is DOWN — stabilize them before leaving</>
            : <><AlertIcon /> {hud.exitDriverNick}'s body is still on the lot — bring it back to the van</>}
        </div>
      )}
      {threat && <div className={`threat-cue ${hud.enemyAi === 3 ? "strike" : ""}`} role="status">{threat}</div>}
      {/* crosshair + prompt */}
      {!hud.dead && (
        <div className="crosshair">
          <div className="dot" />
          {hud.prompt && (
            <div className="prompt">
              {promptKey !== null && <span className="p-key">{promptKey}</span>}
              {promptKey !== null ? hud.prompt.slice(promptKey.length) : hud.prompt}
            </div>
          )}
          {hud.progress > 0 && hud.progress < 1 && (
            <div className="progress-wrap">
              <div className="progress-label">{hud.progressKind === "revive" ? "PICKING UP" : "INSTALLING"}</div>
              <div className="progress-bar"><div style={{ width: `${hud.progress * 100}%` }} /></div>
            </div>
          )}
        </div>
      )}

      {/* damage vignette (reduceFlash dampens the red pulse) */}
      {hud.damageFlash > 0 && (
        <div className="vignette" style={{ opacity: hud.damageFlash * (reduceFlash ? 0.22 : 0.7) }} />
      )}
      {(hud.enemyAi === 2 || hud.enemyAi === 3) && hud.enemyDist < 16 && !reduceFlash && <div className="chase-vignette" />}

      {/* directional damage indicator: wedge around the crosshair pointing at
          the source; rotates clockwise for a positive bearing, opacity tracks
          the damage flash fade. Stays mounted so CSS can fade it. */}
      <div className={`dmg-dir ${dmgOn ? "on" : ""}`}>
        <div
          className="dmg-dir-rot"
          style={{ transform: `rotate(${dmgDir ?? 0}rad)`, opacity: Math.max(0, hud.damageFlash) }}
        >
          <span className="dmg-dir-wedge" />
        </div>
      </div>

      {/* downed banner: mid-lower screen, above the vitals bars */}
      {hud.downed && !hud.dead && (hud.phase === "scavenge" || hud.phase === "escape") && (
        <div className="downed-banner">
          <b>DOWNED</b> - your crew can stabilize you
          {helper && (
            <span className="downed-helper">
              Nearest: {helper.nick} - {Math.round(helper.dist)} m
            </span>
          )}
        </div>
      )}

      {/* first-shift controls card: bottom-left above the scanner */}
      <div className={`controls-card ${controlsOn ? "on" : ""}`}>
        <div className="cc-head">FIRST SHIFT - QUICK REFERENCE</div>
        <div className="cc-grid">
          <span><b>WASD</b> move</span>
          <span><b>Shift</b> sprint</span>
          <span><b>Mouse</b> look</span>
          <span><b>LMB</b> haul cargo</span>
          <span><b>RMB</b> stabilize</span>
          <span><b>E</b> stow / doors / board</span>
          <span><b>F</b> flashlight</span>
          <span><b>Q</b> ping</span>
          <span><b>1/2/3</b> pack slots</span>
          <span><b>G</b> drop held/stowed</span>
          <span><b>E</b> haul a fallen body</span>
          <span><b>Z/X/C</b> quick chat</span>
          <span><b>Space</b> jump/handbrake</span>
          <span><b>H</b> horn</span>
        </div>
      </div>

      {/* latency chip */}
      {hud.ping >= 0 && hud.connStatus === "connected" && (
        <div className={`lat-chip ${hud.ping > 300 ? "red" : hud.ping >= 120 ? "amber" : ""}`}>
          {hud.ping} ms
        </div>
      )}

      {/* escape-phase compass to the van; stays mounted so CSS can fade it */}
      <div className={`compass ${compass ? "on" : ""}`}>
        <span
          className="compass-arrow"
          style={compass ? { transform: `rotate(${compass.rot}rad)` } : undefined}
        />
        {compass && <span>VAN - {Math.round(compass.dist)} m</span>}
      </div>

      {/* top center: timer + quota */}
      <div className="topbar">
        <div className={`timer ${danger ? "danger" : ""}`}>{fmtTime(hud.timer)}</div>
        <div className="quota">
          <span className="q-label">SALVAGE</span>
          <span className="q-value">
            ${hud.salvage} <em>/ ${hud.quota}</em>
          </span>
          <div className="q-bar">
            <div style={{ width: `${quotaPct}%` }} />
          </div>
        </div>
        <div className="objectives">
          <span className={hud.partInstalled ? "done" : ""}>
            {hud.partInstalled ? "✔ van repaired" : "… distributor cap"}
          </span>
          <span className={quotaPct >= 100 ? "done" : ""}>
            {quotaPct >= 100 ? "✔ quota met" : "… quota"}
          </span>
          <span className={hud.gateOpen ? "done escape" : ""}>
            {hud.gateOpen ? "GATE OPEN — DRIVE" : "… exit gate"}
          </span>
        </div>
      </div>

      {hud.escalation >= 2 && (
        <div className={`esc-banner ${hud.escalation >= 3 ? "hot" : ""}`}>
          {hud.escalation >= 3 ? "IT IS ANGRY" : "IT IS STIRRING"}
        </div>
      )}

      {/* bottom left: scanner + vitals */}
      <div className="bottom-left">
        <div className="scanner">
          <div className="scanner-head">
            <span className="scanner-led" /> DUSTPAN RECOVERY SCANNER
          </div>
          <div className="scanner-row"><span>CARGO</span><b>{hud.carrying ? hud.carryingName : hud.carryBodyNick ? `${hud.carryBodyNick} — BODY` : "—"}</b></div>
          <div className="scanner-row">
            <span>WEIGHT</span>
            <b>
              {hud.carrying ? `${hud.carryingWeight}/5${hud.twoHandle ? " · 2-HANDLE" : ""}` : hud.carryBodyNick ? "HEAVY · NO SPRINT" : "—"}
              {hud.twoHandle && " (slow alone)"}
            </b>
          </div>
          <div className="scanner-row"><span>STRAPS</span><b>{hud.strapped ? "SECURED" : "LOOSE"}</b></div>
          <div className="scanner-row"><span>LINK</span><b className={hud.ping >= 150 ? "warn" : ""}>{hud.ping < 0 ? "--" : `${hud.ping}ms`} {hud.connStatus === "connected" ? "" : hud.connStatus}</b></div>
        </div>
      </div>

      {/* bottom center: vitals */}
      <div className="vitals">
        <div className="bar hp"><div style={{ width: `${hud.hp}%` }} /></div>
        <div className="bar stamina"><div style={{ width: `${hud.stamina}%` }} /></div>
        {hud.downed && (
          <div className="downed">
            DOWN — bleeding out {fmtTime(hud.bleedLeft)} — a teammate can pick you up
          </div>
        )}
        {hud.dead && (
          <div className="dead-note">
            You're done for the night{hud.spectating ? ` — watching ${hud.spectating}` : ""}.{" "}
            <button className="btn small" onClick={onSpectateNext}>Next coworker</button>
          </div>
        )}
      </div>

      {/* driving strip */}
      {hud.seat > 0 && (
        <div className="drive-strip">
          {hud.phase === "arrive" ? (
            iDrive ? (
              <>
                <b>DRIVING THE COURSE</b> · thread the 3 gates, park at the ring · Space brake · H horn
              </>
            ) : (
              <>
                <b>RIDING IN</b> · {hud.exitDriverNick} is driving · E hops out once we've parked
              </>
            )
          ) : hud.seat >= 5 ? (
            hud.driving ? (
              <>
                <b>DRIVING THE CART</b> · W/S throttle · A/D steer · Space brake · E to hop out (stopped)
              </>
            ) : (
              <>
                <b>CART PASSENGER</b> · E to hop out (when stopped)
              </>
            )
          ) : hud.driving ? (
            <>
              <b>DRIVING</b> · W/S throttle · A/D steer · Space handbrake · H horn · E to get out (stopped)
              {iAmExitDriver && " · you're the exit driver — they can't leave without you"}
            </>
          ) : (
            <>
              <b>PASSENGER</b> · E to hop out (when stopped)
            </>
          )}
          {hud.leaveWarn > 0 && <span className="leave-warn"><AlertIcon /> {hud.leaveWarn} left behind — press W again to abandon them</span>}
        </div>
      )}

      {/* pack slots: stowed small loot; 1/2/3 selects, G drops, E at the open van loads */}
      {hud.seat === 0 && !hud.dead && hud.slots.length > 0 && (
        <div className="pack">
          {hud.slots.map((s, i) => (
            <div key={i} className={`pack-slot ${i === hud.slotSel ? "active" : ""} ${s.id ? "full" : ""}`}>
              <span className="pk-key">{i + 1}</span>
              {s.id ? (
                <span className="pk-item">
                  <b>{s.name}</b>
                  <em>${s.value}</em>
                </span>
              ) : (
                <span className="pk-empty">—</span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* accessibility captions: the last critical audio cue, in text */}
      {hud.caption && performance.now() - hud.caption.at < 2600 && (
        <div className="caption-bar" key={hud.caption.at}>{hud.caption.text}</div>
      )}

      {/* floating +$ labels (engine projects the world position at spawn) */}
      <div className="floaters">
        {hud.floaters.map((f) => (
          <span className="floater" key={f.id} style={{ left: f.x, top: f.y }}>
            {f.text}
          </span>
        ))}
      </div>

      {/* right: teammates */}
      <div className="team">
        {hud.teammates.map((t) => (
          <div key={t.sid} className={`mate ${t.dead ? "dead" : t.downed ? "downed" : ""} ${t.connected ? "" : "dc"}`}>
            <span className="dot" style={{ background: crewHex(t.color) }} />
            <span className="m-nick">{t.nick}</span>
            {t.seat > 0 && <span className="m-seat"><VanIcon size={11} /></span>}
            {!t.connected && <span className="dc-tag">dc</span>}
            <div className="m-hp"><div style={{ width: `${t.hp}%` }} /></div>
            {t.sid === hud.exitDriver && !t.dead && <span className="m-flag drive">DRIVE</span>}
            {t.downed && !t.dead && <span className="m-flag">DOWN</span>}
            {t.dead && <span className="m-flag">{t.bodyVan ? "HOME" : "LOST"}</span>}
            {!t.downed && !t.dead && <span className="m-dist">{t.dist}m</span>}
          </div>
        ))}
      </div>

      {/* corner: fps + quick chat reminder + caffeine tag */}
      <div className="corner-meta">
        <span>{hud.fps} fps</span>
        <span>Z HELP CARRY · X ENEMY HERE · C BACK TO VAN</span>
        {hud.caffeinated && <span className="caffe-tag"><CoffeeIcon /> CAFFEINATED</span>}
      </div>

      {paused && <div className="pause-note" />}
    </div>
  );
}
