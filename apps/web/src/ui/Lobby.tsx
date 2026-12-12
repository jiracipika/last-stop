// Crew room overlay: roster, ready-up, invite code, host start + the
// gas-station stop (per-player pre-shift shop). Doubles as the solo run's
// staging room: no ready-up, one "Clock in", the round ladder on show.
import React, { useState } from "react";
import { SHOP, MAPS, MAP_IDS } from "@last-stop/shared";
import { crewHex } from "../game/palette.js";
import { CrewOptions, HEADGEAR } from "./CrewOptions.js";
import { CoffeeIcon, FlashlightIcon } from "./icons.js";
import type { Net } from "../net.js";
import type { HudState } from "../game/store.js";
import type { Prefs } from "../App.js";

export function LobbyOverlay({
  net,
  hud,
  prefs,
  savePrefs,
  onLeave,
}: {
  net: Net;
  hud: HudState;
  prefs: Prefs;
  savePrefs: (prefs: Prefs) => void;
  onLeave: () => void;
}): React.ReactElement {
  const localHost = import.meta.env.MODE === "selfhost" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const [addresses, setAddresses] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  React.useEffect(() => {
    if (!localHost) return;
    const controller = new AbortController();
    fetch("/lan-addresses", { signal: controller.signal })
      .then(response => response.json())
      .then(setAddresses)
      .catch(() => { /* The room code and manual address fallback remain available. */ });
    return () => controller.abort();
  }, [localHost]);
  const [copied, setCopied] = useState(false);
  const [outfit, setOutfit] = useState<{ nick: string; color: number; hat: number } | null>(null);
  const st = net.state;
  // First full state hasn't landed yet (the SDK resolves joining before its
  // initial schema sync): name the wait instead of showing a bare overlay.
  if (!st) {
    return (
      <div className="lobby">
        <div className="lobby-wait" role="status">
          <b>CLOCKING IN</b> — finding your seat in the crew room…
        </div>
      </div>
    );
  }
  const players = [...st.players.entries()].map(([sid, p]) => ({ sid, p }));
  const me = st.players.get(net.sid);
  const allReady = players.every(({ p }) => p.ready && p.connected);
  const connected = net.status === "connected";
  const taken = players.filter(({ sid }) => sid !== net.sid).map(({ p }) => p.color);
  const solo = st.solo;
  // the round on deck: the server keeps the ladder (0 = fresh run, round 1)
  const round = Math.max(1, st.round);
  const nextSite = MAPS[st.nextMapId] ?? MAPS.motel!;
  const canPickSite = !!me?.host && connected && st.phase === "lobby";

  // /?code= pre-fills the title screen's join field (Title.inviteCodeFromUrl)
  const origin = localHost ? selected || addresses[0] : location.origin;
  const inviteLink = `${origin}${location.pathname}?code=${hud.roomCode}`;

  const switchSite = (): void => {
    const idx = MAP_IDS.indexOf(st.nextMapId as (typeof MAP_IDS)[number]);
    net.act("map", { id: MAP_IDS[(idx + 1) % MAP_IDS.length] });
  };

  return (
    <div className="lobby">
      {/* gas-station stop: last chance before the lot. Personal budget; the
          coffee and the flashlight cost 4+7 of a $10 allowance — pick one. */}
      <div className="lobby-panel gas-stop">
        <h2>Gas &amp; Sips</h2>
        <div className="gas-budget">
          POCKET MONEY <b>${me?.budget ?? SHOP.BUDGET}</b>
        </div>
        <ul className="gas-shelf">
          {SHOP.ITEMS.map((item) => {
            const owned = me ? (item.id === "coffee" ? me.caffeinated : me.hasFlashlight) : false;
            return (
              <li key={item.id} className={owned ? "owned" : ""}>
                <div className="gas-item">
                  <span className="gas-name">
                    {item.id === "coffee" ? <CoffeeIcon /> : <FlashlightIcon />} {item.name}
                  </span>
                  <span className="gas-price">${item.price}</span>
                </div>
                <p>{item.desc}{solo && item.id === "flashlight" ? " In a solo run the torch is yours for every round." : ""}</p>
                <button
                  className="btn small"
                  disabled={!connected || !me || owned || (me?.budget ?? 0) < item.price}
                  onClick={() => net.act("shop", { item: item.id })}
                >
                  {owned ? "Purchased" : `Buy ${item.name}`}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="hint">Supplies are optional. Buy them before the crew leaves.</p>
      </div>
      <div className="lobby-panel">
        <h2>{solo ? "Solo Run" : "Crew Room"}</h2>
        {solo ? (
          <div className="run-card" role="status">
            <div className="run-round">ROUND <b>{round}</b></div>
            <div className="run-stats">
              <span>{st.roundsCleared} cleared</span>
              <span><b>${st.banked}</b> banked</span>
            </div>
            <p className="hint">
              Clear a round to bank its salvage and climb: the quota rises, the clock shrinks, the
              Caretaker quickens, and every round moves to the other site. A wipe or a timeout ends the run.
            </p>
          </div>
        ) : (
          <div className="invite">
            <span>
              Room code <b className="code">{hud.roomCode}</b>
            </span>
            {localHost && addresses.length > 1 && (
              <select aria-label="Wi-Fi address" value={origin} onChange={event => setSelected(event.target.value)}>
                {addresses.map(address => <option key={address}>{address}</option>)}
              </select>
            )}
            {import.meta.env.MODE === "selfhost" && origin && (
              <span className="lan-address">On the same Wi-Fi, open <strong>{origin}</strong> and enter the code.</span>
            )}
            {!origin ? (
              <span>On the same Wi-Fi, open this computer’s Wi-Fi IP on port {location.port} and enter the code.</span>
            ) : navigator.clipboard ? (
              <button
                className="btn small"
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteLink).then(
                    () => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    },
                    () => undefined,
                  );
                }}
              >
                {copied ? "Copied" : "Copy invite link"}
              </button>
            ) : (
              <input aria-label="Invite link" readOnly value={inviteLink}
                onFocus={(event) => event.currentTarget.select()} />
            )}
          </div>
        )}
        <ul className="roster">
          {players.map(({ sid, p }) => (
            <li key={sid} className={p.connected ? "" : "dc"}>
              <span className="dot" style={{ background: crewHex(p.color) }} />
              <span className="nick">{p.nick}{sid === net.sid ? " (you)" : ""}<small>{HEADGEAR[p.hat]}</small></span>
              {p.host && !solo && <span className="host-tag">host</span>}
              {!solo && <span className={`ready ${p.ready ? "on" : ""}`}>{p.ready ? "READY" : "warming up"}</span>}
              {!p.connected && <span className="dc-tag">reconnecting…</span>}
            </li>
          ))}
          {!solo && Array.from({ length: Math.max(0, 4 - players.length) }).map((_, i) => (
            <li key={`empty${i}`} className="empty">
              <span className="dot ghost" /> waiting for a coworker…
            </li>
          ))}
        </ul>
        {/* the site the next shift is worked; the lot behind this panel is
            already showing it */}
        <div className="site-pick">
          <span className="site-label">TONIGHT’S SITE</span>
          <b className="site-name">{nextSite.name}</b>
          <button
            className="btn small"
            aria-label="Switch site"
            disabled={!canPickSite}
            onClick={switchSite}
          >
            Switch site
          </button>
        </div>
        <p className="hint site-tagline">{nextSite.tagline}</p>
        {me && <label className="field">
          <span>Crew wheels · one rider per crew</span>
          <select value={me.gear} onChange={event => net.act("gear", { gear: Number(event.target.value) })}
            disabled={!connected || players.some(({ sid, p }) => sid !== net.sid && p.gear > 0)}>
            <option value={0}>Work boots</option>
            <option value={1}>Roller skates · 12% faster empty-handed</option>
            <option value={2}>Skateboard · 16% faster empty-handed</option>
          </select>
        </label>}
        {me && (outfit ? (
          <div className="lobby-outfit">
            <label className="field outfit-nick">
              <span>Crew name</span>
              <input
                maxLength={16}
                value={outfit.nick}
                placeholder="Rookie"
                onChange={(e) => setOutfit({ ...outfit, nick: e.target.value })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
            <CrewOptions color={outfit.color} hat={outfit.hat} taken={taken}
              onChange={(color, hat) => setOutfit({ ...outfit, color, hat })} />
            <button className="btn small" disabled={!connected || taken.includes(outfit.color) || !outfit.nick.trim()} onClick={() => {
              net.act("profile", { nick: outfit.nick.trim() || me.nick, color: outfit.color, hat: outfit.hat });
              savePrefs({ ...prefs, nick: outfit.nick.trim() || prefs.nick, color: outfit.color, hat: outfit.hat });
              setOutfit(null);
            }}>Save outfit</button>
            <button className="btn small ghost" onClick={() => setOutfit(null)}>Cancel</button>
          </div>
        ) : (
          <button className="btn small ghost outfit-button" onClick={() => setOutfit({ nick: me.nick, color: me.color, hat: me.hat })}>Edit outfit &amp; name</button>
        ))}

        {/* first-shift briefing for the wait: what the night looks like and
            which keys matter. Dismissing it remembers the choice. */}
        <details
          className="lobby-howto"
          open={!prefs.seenHowto}
          onToggle={(e) => {
            if (!(e.currentTarget as HTMLDetailsElement).open && !prefs.seenHowto) {
              savePrefs({ ...prefs, seenHowto: true });
            }
          }}
        >
          <summary>New here? How a shift goes</summary>
          <ol className="howto-steps">
            <li>{solo ? "Clock in when you’re ready." : "Ready up so the host can start."} Drive through three gates to reach the site.</li>
            <li>Haul salvage to the van until you hit quota. <b>LMB</b> carries, <b>E</b> stows small loot in your pack, doors bang — stay quiet.</li>
            <li>The Caretaker walks the lot. The flashlight helps you; sprint noise doesn't. <b>Q</b> pings, <b>Z/X/C</b> quick chat.</li>
            <li>Find the distributor cap, install it, pile in, drive west. The van won't leave a downed exit driver — revive (hold <b>E</b>) or carry the body home (<b>E</b>).</li>
          </ol>
        </details>
        <div className="lobby-actions">
          {solo ? (
            <button className="btn primary" aria-label="Clock in" disabled={!connected || !me || !!outfit} onClick={() => net.act("start")}>
              Clock in — Round {round}
            </button>
          ) : (
            <>
              <button className="btn" disabled={!me || !connected} onClick={() => net.act("ready")}>
                {me?.ready ? "Not ready" : "Ready up"}
              </button>
              {me?.host && (
                <button className="btn primary" disabled={!connected || !allReady || players.length === 0 || !!outfit} onClick={() => net.act("start")}>
                  Start the shift {players.length === 1 ? "(solo practice)" : `(${players.length} crew)`}
                </button>
              )}
            </>
          )}
          <button className="btn ghost" onClick={onLeave}>
            {solo ? "End run" : "Leave"}
          </button>
        </div>
        {!solo && me?.host && !allReady && <p className="hint">Start the shift when everyone is ready.</p>}
      </div>
    </div>
  );
}
