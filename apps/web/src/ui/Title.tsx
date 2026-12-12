// Title screen: neon sign vibes, nickname + color + headgear, create/join,
// and the solo run.
import React, { useEffect, useRef, useState } from "react";
import { CrewOptions } from "./CrewOptions.js";
import { matchmakingMessage } from "../net.js";
import type { Prefs } from "../App.js";

export type EnterMode = "create" | "join" | "solo" | "quick" | "localSolo";

// Invite links land here as /?code=CODE (legacy links used ?room=). Sanitize
// hard: uppercase, keep A-Z0-9 only, cap at 5 (the room-code format).
function inviteCodeFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("code") ?? params.get("room") ?? "";
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
}

export function TitleScreen({
  prefs,
  savePrefs,
  onEnter,
}: {
  prefs: Prefs;
  savePrefs: (p: Prefs) => void;
  onEnter: (mode: EnterMode, code: string) => Promise<void>;
}): React.ReactElement {
  const [code, setCode] = useState(inviteCodeFromUrl);
  const [busy, setBusy] = useState<EnterMode | null>(null);
  const [error, setError] = useState("");
  const joinInputRef = useRef<HTMLInputElement | null>(null);
  const prefilled = code !== "";
  const lan = import.meta.env.MODE === "selfhost";
  const createLabel = busy === "create" ? "Connecting…" : lan ? "Host a Wi-Fi game" : "Start a new shift";

  // An invite-link code focuses the join field so the friend only adds a name.
  useEffect(() => {
    if (prefilled) joinInputRef.current?.focus();
    // mount-only: the URL cannot change while the title screen is up
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = async (mode: EnterMode) => {
    if (busy) return;
    if (mode === "join" && !/^[A-Z0-9]{5}$/.test(code)) return;
    setError("");
    setBusy(mode);
    try {
      await onEnter(mode, code);
    } catch (error) {
      setError(mode === "localSolo"
        ? "Could not load solo mode. Reload the page and try again."
        : matchmakingMessage(error, mode === "join" ? "join" : "create"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="title-screen">
      <div className="title-backdrop" />
      <div className="title-panel">
        <h1 className="game-title">LAST<span>STOP</span></h1>
        <p className="tagline">
          Your recovery van is stranded on the night shift. Haul enough salvage, fix the van, and get
          out before the Caretaker catches you.
        </p>
        <div className="form-head">Night shift sign-in</div>

        <label className="field">
          <span>Crew name</span>
          <input
            maxLength={16}
            value={prefs.nick}
            placeholder="Rookie"
            onChange={(e) => savePrefs({ ...prefs, nick: e.target.value })}
          />
        </label>

        <CrewOptions color={prefs.color} hat={prefs.hat}
          onChange={(color, hat) => savePrefs({ ...prefs, color, hat })} />

        <div className="title-actions">
          <button className="btn primary" disabled={busy !== null} onClick={() => void go("quick")}>
            {busy === "quick" ? "Finding crew…" : lan ? "Find a local crew" : "Find a public crew"}
          </button>
          <button className="btn" disabled={busy !== null} onClick={() => void go("localSolo")}>
            {busy === "localSolo" ? "Loading…" : "Play solo locally"}
          </button>
          <p className="title-mode-note">
            Solo runs play in your browser and bank salvage between sites.
          </p>
          <button className="btn" disabled={busy !== null} onClick={() => void go("create")}>
            {createLabel}
          </button>
          <div className="join-row">
            <input
              ref={joinInputRef}
              maxLength={5}
              placeholder="CODE"
              aria-label="Room code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && void go("join")}
            />
            <button className="btn" disabled={busy !== null || !/^[A-Z0-9]{5}$/.test(code)} onClick={() => void go("join")}>
              {busy === "join" ? "Connecting…" : "Join crew"}
            </button>
          </div>
          <details className="title-controls">
            <summary>More ways to play</summary>
            <button className="btn" disabled={busy !== null} onClick={() => void go("solo")}>
              {busy === "solo" ? "Connecting…" : "Solo run (online)"}
            </button>
            <p className="title-mode-note">
              {lan ? "Keep the host computer running. Friends join from its Wi-Fi address." : <>To host over Wi-Fi, run pnpm host on one computer. <a href="https://github.com/jiracipika/last-stop#host-a-crew-on-your-computer" target="_blank" rel="noreferrer">
                Set up a crew server on your computer
              </a></>}
            </p>
          </details>
          {error && <p role="alert" className="title-connect-error">{error}</p>}
        </div>

        {/* First visit: the job briefing opens with the controls so nobody
            joins blind; returning players get the collapsed short form. */}
        <details
          className="title-controls"
          open={!prefs.seenHowto}
          onToggle={(e) => {
            if (!(e.currentTarget as HTMLDetailsElement).open && !prefs.seenHowto) {
              savePrefs({ ...prefs, seenHowto: true });
            }
          }}
        >
          <summary>{prefs.seenHowto ? "Controls" : "First night? Here's the job"}</summary>
          <ol className="howto-steps">
            <li>Find a public crew, invite friends with a room code, or clock in solo. Drive through three gates to reach the site.</li>
            <li>Grab salvage from the site until you hit quota — the van is your stash.</li>
            <li>Find the distributor cap so the van can start again.</li>
            <li>All aboard, drive west. The van waits for the exit driver — nobody gets left.</li>
          </ol>
          <div className="controls-hint">
            <span><b>WASD</b> Move or drive · <b>Mouse</b> Look · <b>Shift</b> Sprint</span>
            <span><b>E</b> Interact or stow · <b>LMB</b> Carry · <b>G</b> Drop</span>
            <span><b>Space</b> Jump or brake · <b>1–3</b> Pack slots · <b>Esc</b> Pause</span>
          </div>
        </details>
      </div>
    </div>
  );
}
