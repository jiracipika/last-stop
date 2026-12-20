// Engine: three.js renderer + game view orchestration. Runs its own rAF loop;
// React only reads the HudStore. Doubles as the title-screen attract renderer:
// it boots once at the title (no room state) and the SAME canvas / WebGL
// context / World3D then serves the whole session — joining only hands the
// camera from the attract path to the gameplay path (see setAttract).
import { ContactShadows } from "./contactShadows.js";
import * as THREE from "three";
import {
  vanLocalToWorld, vanWorldToLocal, vanRearHandles, AABB, HIDE, doorAabb, ITEM_DEFS, PLAYER, VAN, CARRY, dist2d, clamp,
  CART, SEAT, stowable, missionSeconds, soloSeconds,
  SnapBuf, isIndoorSurface, hasLineOfSight, mapById, DEFAULT_MAP_ID,
  type RoomState, type PlayerState, type MapDef, QUICK_MESSAGES,
} from "@last-stop/shared";
import { World3D } from "./world3d.js";
import { VanView } from "./van3d.js";
import { CartView } from "./cart3d.js";
import { EnemyView } from "./enemy3d.js";
import { AvatarView } from "./avatars.js";
import { buildWorkwearTexture } from "./textures.js";
import { ItemView } from "./items3d.js";
import { Predictor } from "./predict.js";
import { LOCAL_INTERP_DELAY_MS } from "./localTiming.js";
import { InputManager, type ActionKind, type FrameInput } from "./input.js";
import { audio } from "./audio.js";
import { paletteMode } from "./palette.js";
import type { Net, Ev } from "../net.js";
import type { HudStore } from "./store.js";

export interface QualitySettings {
  quality: "low" | "medium" | "high";
  headBob: boolean;
  shake: boolean;
  sensitivity: number;
  /** accessibility: caption critical audio cues as text */
  captions: boolean;
  /** accessibility: damp sudden flashes (damage vignette, lightning) */
  reduceFlash: boolean;
}

interface Marker3D {
  mesh: THREE.Group;
  until: number;
}

interface TargetInfo {
  kind: string;
  id: string;
  label: string;
}

const clamp01 = (v: number) => clamp(v, 0, 1);
const DEFAULT_MAP_COURSE = mapById(DEFAULT_MAP_ID).course;

// ---- night grade ----
// The lot used to sit nearly black between the lamps: wrecks, the cart and
// whole facades fell below the tonemap floor. The fill below keeps it night
// (cool, low-sun) while making silhouettes readable — lamps still own the
// pools of warm light, the fill only lifts the shadows off pure black.
const NIGHT_EXPOSURE = 1.5;
const NIGHT_AMBIENT = 0x55688f;
const NIGHT_AMBIENT_I = 2.1;
const NIGHT_MOON = 0xb8cde8;
const NIGHT_MOON_I = 2.4;

// ---- moment-to-moment feel tuning (client-only; no server parity impact) ----
const BASE_FOV = 75;
const SPRINT_FOV_KICK = 6; // degrees of FOV widen while sprinting
const FOV_EASE_RATE = 9; // exponential ease toward the sprint FOV target
const BOB_AMPLITUDE = 0.045; // meters of view-bob at full walk speed
const BUMP_MIN_IMPULSE = 2; // m/s of collision-stripped velocity that counts as a slam
const BUMP_COOLDOWN = 0.4; // seconds between wall-thud sounds
const REMOTE_STRIDE = 2.0; // meters of rendered travel per remote teammate footstep
const INTERP_DELAY_MS = 120; // remote entities render this far behind the newest patch

// ---- attract mode (title-screen cinematic) ---------------------------------
// A closed loop of slow dolly moves past the lot's landmarks: the PALE
// LANTERN sign, the porch bulbs, the parked van, then a crane back out to the
// wide shot. Tuned by eye — every number lives in this table. Segment easing
// is smoothstep, so velocity hits zero at every pose and the loop wraps with
// no visible seam. The camera is a pure function of wall-clock t, which makes
// stop/resume (hidden tab, cancelled join) pop-free.
const ATTRACT_FOV = 66; // narrower lens than gameplay; the FOV ease hands it back on join

interface AttractPose {
  pos: [number, number, number];
  look: [number, number, number];
  dur: number; // seconds of travel to the NEXT pose
}

const ATTRACT_PATH: AttractPose[] = [
  // wide establishing shot from the south-west fence line: motel facade,
  // sign, lamp pool — the whole lot in one frame
  { pos: [-26, 10.5, 15], look: [-6, 2.0, -6], dur: 12 },
  // slow push in on the sign's lit face (it faces the south-east)
  { pos: [-4.5, 2.8, 5.5], look: [-13, 4.6, -2.5], dur: 13 },
  // glide east along the walkway, porch bulbs and dead windows sliding past
  { pos: [9.5, 2.6, 0.5], look: [-2, 2.2, -7.8], dur: 13 },
  // swing around the van's rear three-quarter at its lot spawn
  { pos: [8.5, 2.6, 20.5], look: [2, 1.5, 13.5], dur: 12 },
];
const ATTRACT_LOOP_LEN = ATTRACT_PATH.reduce((s, p) => s + p.dur, 0); // 50 s

/** Checkpoint gates for the drive-in course: two posts + a crossbar + a
 *  hanging flag per stage, plus the parking ring at the lot spot. Unlit
 *  materials so they read at night; recolored per-frame by stage progress. */
function enableShadows(object: THREE.Object3D): void {
  if (object instanceof THREE.Mesh && !object.material.transparent && !object.material.isMeshBasicMaterial) {
    object.castShadow = true;
    object.receiveShadow = true;
  }
}

function buildCourseGates(course: MapDef["course"]): THREE.Group {
  const root = new THREE.Group();
  const mkGate = (x: number, z: number) => {
    const g = new THREE.Group();
    const postMat = new THREE.MeshBasicMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.85 });
    const barMat = new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.9 });
    const flagMat = new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.75, side: THREE.DoubleSide });
    const post = (zz: number) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 2.7, 8), postMat);
      m.position.set(x, 1.35, zz);
      return m;
    };
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 5.4), barMat);
    bar.position.set(x, 2.55, z);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.46), flagMat);
    flag.rotation.y = Math.PI / 2;
    flag.position.set(x, 2.24, z - 0.12);
    g.add(post(z - 2.7), post(z + 2.7), bar, flag);
    return g;
  };
  for (const cp of course.STAGES) root.add(mkGate(cp.x, cp.z));
  const park = new THREE.Mesh(
    new THREE.RingGeometry(2.6, 3.2, 28),
    new THREE.MeshBasicMaterial({ color: 0x9dff8f, transparent: true, opacity: 0.6, side: THREE.DoubleSide }),
  );
  park.rotation.x = -Math.PI / 2;
  park.position.set(course.PARK.x, 0.05, course.PARK.z);
  root.add(park);
  root.visible = false;
  return root;
}

// The remote-entity interpolation buffer (SnapBuf) lives in shared now
// (packages/shared/src/interp.ts): bounded extrapolation through jitter gaps
// instead of freeze-then-fast-forward — the enemy/crew/van rubber-band fix.
export class Engine {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  world3d: World3D;
  vanView: VanView;
  cartView: CartView;
  private readonly workwear = buildWorkwearTexture();
  enemyView = new EnemyView(this.workwear);
  avatars = new Map<string, AvatarView>();
  itemViews = new Map<string, ItemView>();
  markers3d: Marker3D[] = [];
  predictor: Predictor;
  store: HudStore;
  net: Net;
  settings: QualitySettings;
  /** the site currently rendered (the engine swaps it when a room opens on another).
   *  Falls back to the default site when no World3D is attached (unit seams
   *  drive targeting through the prototype alone). */
  get map(): MapDef {
    return this.world3d?.map ?? mapById(DEFAULT_MAP_ID);
  }

  /** Swap quality/accessibility settings live (pause-menu toggles). */
  setSettings(s: QualitySettings): void {
    this.settings = s;
    if (this.inputInstance) this.inputInstance.sensitivity = s.sensitivity;
    this.world3d.setReduceFlash(s.reduceFlash);
    // palette swap: rebuild the crew's 3D avatars under the new colors (HUD
    // dots resolve through crewHex live; avatar suits bake color at build)
    if (paletteMode() !== this.lastPaletteMode) {
      this.lastPaletteMode = paletteMode();
      for (const av of this.avatars.values()) {
        this.scene.remove(av.group);
        av.dispose();
      }
      this.avatars.clear();
    }
    this.applyQuality();
  }
  private lastPaletteMode = false;
  /** True while the title cinematic owns the camera (no room joined). */
  private attractMode = true;
  /** Wired by App: drops the title back to its static backdrop if the
   *  attract loop ever throws, so a broken menu never blocks joining. */
  onAttractFail: (() => void) | null = null;
  inputPaused = false;
  private inputInstance: InputManager | null = null;
  /**
   * Input listeners attach on first need, not at construction: at the title
   * they would swallow WASD/Space keystrokes (the manager preventDefaults
   * movement keys on window) while the player types in the sign-in sheet.
   */
  get input(): InputManager {
    if (!this.inputInstance) {
      this.inputInstance = new InputManager(this.renderer.domElement, () => {
        const phase = this.net.state?.phase;
        return !this.inputPaused && !!phase && phase !== "lobby" && phase !== "results";
      });
      this.inputInstance.sensitivity = this.settings.sensitivity;
      this.inputInstance.onAction = (a) => this.onAction(a);
      this.inputInstance.onLockDenied = () => this.store.set({ lockDenied: true });
      this.inputInstance.onClear = () => {
        this.heldTarget = null;
        this.store.set({ progress: 0, progressKind: "" });
        this.net.sendInput({
          mx: 0, mz: 0, sprint: false, jump: false, brake: false, interact: false, stabilize: false,
        });
      };
    }
    return this.inputInstance;
  }

  private raf = 0;
  private lastFrame = 0;
  private running = false;
  /** seq of the last input packet sent — the ONE counter (mirrored into the
   *  predictor's ring tags; the server acks it back via PlayerState.inputSeq) */
  private sendSeq = 0;
  private target: TargetInfo | null = null;
  private heldTarget: TargetInfo | null = null;
  private cameraSeat = 0;
  private vehicleYaw = 0;
  private shakeAmount = 0;
  // ---- impact feel (game-feel pass) ----
  /** hit-stop: while now < hitstopUntil, interpolated entities render at the
   *  pinned patch time (the world visibly lurches to a halt for ~90 ms on a
   *  Caretaker strike). Input/prediction keep running on real time. */
  private hitstopUntil = 0;
  private hitstopPinAt = 0;
  /** FOV punch decays 1→0 after a strike; zooms the lens IN briefly */
  private fovPunch = 0;
  /** scale-pop timers per item view: id -> performance.now() until */
  private itemPops = new Map<string, number>();
  /** floating "+$X secured" labels (screen-space, projected at spawn) */
  private floaters = new Map<number, { text: string; x: number; y: number; until: number }>();
  private floaterId = 1;
  private floatersRev = 0;
  private floatersPushed = 0;
  private bobPhase = 0;
  private lastEnemyAi = 0;
  private lastEnemyChaseSid = ""; // previous frame's chase target, for the lost-you cue
  private lastEnemyX = 0;
  private lastEnemyZ = 0;
  private estepDist = 0;
  private clinkTimer = 3;
  private spottedCd = 0; // chase-entry sting cooldown (someone else's chase)
  private youSpottedCd = 0; // targeted-you sting cooldown (short: re-sightings re-warn)
  private lostCd = 0; // lost-the-trail cooldown
  private itickTimer = 1.8; // investigate cloth-tick cadence
  private spectateIdx = 0;
  private fpsAcc = 0;
  private fpsN = 0;
  private bangToastCd = 0;
  /** Drive-in course gates + park ring (visible only during the "arrive"
   *  phase; per-gate color tracks threaded progress). Rebuilt per site. */
  private courseGates: THREE.Group = buildCourseGates(DEFAULT_MAP_COURSE);
  private remoteBufs = new Map<string, SnapBuf>();
  private vanBuf = new SnapBuf();
  private cartBuf = new SnapBuf();
  private enemyBuf = new SnapBuf();
  private lastPatchAt = 0;
  private watchedRoom: unknown = null; // room instance the patch stamp is wired to
  private hudTimer = 0;
  private lastPhase = "lobby";
  private lastPullT = 0; // previous frame's van.pullT, for the pull-away cue
  private pullCued = false; // engine-start rumble fires once per mission
  private stormOn = false;
  private wasSeated = 0;
  private disposers: (() => void)[] = [];
  /** Dev photo mode: when set, the camera holds this pose (world -> lookAt). */
  frozenCam: { x: number; y: number; z: number; tx: number; ty: number; tz: number } | null = null;
  // scene-wide night fill (see NIGHT_* constants); recolored per site
  private ambient: THREE.AmbientLight;
  private moon: THREE.DirectionalLight;
  private readonly contacts = new ContactShadows();
  private hemi: THREE.HemisphereLight;

  constructor(canvas: HTMLCanvasElement, net: Net, store: HudStore, settings: QualitySettings) {
    this.store = store;
    this.net = net;
    this.settings = settings;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: settings.quality !== "low", powerPreference: "high-performance" });
    this.renderer.setClearColor(mapById(DEFAULT_MAP_ID).theme.sky);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = NIGHT_EXPOSURE;
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.08, 240);
    this.scene.fog = new THREE.FogExp2(0x101923, 0.021);

    this.ambient = new THREE.AmbientLight(NIGHT_AMBIENT, NIGHT_AMBIENT_I);
    this.scene.add(this.ambient);
    this.moon = new THREE.DirectionalLight(NIGHT_MOON, NIGHT_MOON_I);
    this.moon.position.set(40, 60, -50);
    this.scene.add(this.moon, this.contacts.mesh);
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.moon.shadow.mapSize.set(2048, 2048);
    Object.assign(this.moon.shadow.camera, { left: -49, right: 49, bottom: -49, top: 49, near: 1, far: 155 });
    this.moon.shadow.camera.updateProjectionMatrix();
    this.moon.shadow.normalBias = 0.035;
    this.moon.shadow.bias = -0.00018;
    this.moon.shadow.radius = 2;
    this.hemi = new THREE.HemisphereLight(0x3a4a66, 0x1c1f26, 0.5);
    this.scene.add(this.hemi);

    this.world3d = new World3D();
    this.world3d.setReduceFlash(settings.reduceFlash);
    this.scene.add(this.world3d.group);
    this.vanView = new VanView(this.world3d.textureKit);
    this.scene.add(this.vanView.group);
    this.cartView = new CartView(this.world3d.textureKit, this.workwear);
    this.scene.add(this.cartView.group);
    this.scene.add(this.enemyView.group);
    for (const model of [this.vanView, this.cartView, this.enemyView]) {
      model.group.traverse(enableShadows);
    }
    this.courseGates = buildCourseGates(this.world3d.map.course);
    this.scene.add(this.courseGates);
    this.applySiteTheme();

    this.predictor = new Predictor(() => this.dynamicColliders());
    // InputManager is created lazily by the `input` getter: at the title its
    // window listeners would eat the nickname field's keystrokes.

    this.disposers.push(net.onEvent((e) => this.handleEvent(e)));
    // net.room?.onStateChange is NOT subscribed here: at boot (attract mode)
    // no room exists yet — the subscription is attached lazily in frame().
    this.disposers.push(net.onStatus(() => {
      if (net.status !== "connected") this.inputInstance?.clear();
      store.set({ connStatus: net.status, connDetail: net.statusDetail });
    }));

    this.applyQuality();
    this.resize();
    const onResize = () => this.resize();
    window.addEventListener("resize", onResize);
    this.disposers.push(() => window.removeEventListener("resize", onResize));

    // Attract power-saving: a hidden tab must not keep rendering the menu
    // cinematic. The game loop is deliberately left alone — rAF is already
    // suspended by the browser for hidden tabs and mid-mission sim state
    // would only stutter on an explicit stop/start.
    const onVisibility = () => {
      if (document.hidden) {
        if (this.attractMode) this.stop();
      } else if (this.attractMode) {
        this.start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    this.disposers.push(() => document.removeEventListener("visibilitychange", onVisibility));

    // WebGL context loss: keep the page alive and recover when it returns
    const onCtxLost = (e: Event) => {
      e.preventDefault();
      store.toast("Graphics context lost — recovering…", "warn");
    };
    const onCtxRestored = () => {
      store.toast("Graphics recovered", "good");
      this.resize();
    };
    canvas.addEventListener("webglcontextlost", onCtxLost);
    canvas.addEventListener("webglcontextrestored", onCtxRestored);
    this.disposers.push(() => {
      canvas.removeEventListener("webglcontextlost", onCtxLost);
      canvas.removeEventListener("webglcontextrestored", onCtxRestored);
    });
  }

  private dynamicColliders(): AABB[] {
    // static walls + closed doors + the van hull (mirrors server
    // playerColliders — the missing van AABB made the server stop the player
    // where the client walked straight in, snapping back on every reconcile)
    const map = this.map;
    const closed: AABB[] = [];
    const st = this.net.state;
    if (st) {
      for (const ds of st.doors.values()) {
        if (!ds.open) {
          const def = map.doors.find((d) => d.id === ds.id);
          if (def) closed.push(doorAabb(def));
        }
      }
      const c = Math.abs(Math.cos(st.van.yaw));
      const s = Math.abs(Math.sin(st.van.yaw));
      const hx = c * VAN.HALF_W + s * VAN.HALF_L;
      const hz = s * VAN.HALF_W + c * VAN.HALF_L;
      closed.push({ x0: st.van.x - hx, x1: st.van.x + hx, z0: st.van.z - hz, z1: st.van.z + hz });
      const cc = Math.abs(Math.cos(st.cart.yaw));
      const cs = Math.abs(Math.sin(st.cart.yaw));
      const chx = cc * CART.HALF_W + cs * CART.HALF_L;
      const chz = cs * CART.HALF_W + cc * CART.HALF_L;
      closed.push({ x0: st.cart.x - chx, x1: st.cart.x + chx, z0: st.cart.z - chz, z1: st.cart.z + chz });
    }
    return map.staticColliders.concat(closed);
  }

  /** sky, fog and hemisphere fill follow the site (the drive-in night is a
   *  touch greyer than the motel's blue) */
  private applySiteTheme(): void {
    const sky = this.map.theme.sky;
    this.renderer.setClearColor(sky);
    (this.scene.fog as THREE.FogExp2).color.setHex(sky);
    this.hemi.intensity = 0.8 + this.map.theme.hemi;
  }

  /**
   * Swap the rendered lot to another site. Called from the frame loop when
   * the room's mapId stops matching what is on screen (a solo run's site
   * rotation, or the host's pick in the crew room). The van, cart and crew
   * keep their objects — only the lot is rebuilt — and every interpolation
   * buffer is dropped so nothing glides across the new map from an old pose.
   */
  private swapSite(mapId: string): void {
    const old = this.world3d.group;
    if (!this.world3d.load(mapId)) return;
    this.scene.remove(old);
    this.scene.add(this.world3d.group);
    this.scene.remove(this.courseGates);
    this.courseGates = buildCourseGates(this.map.course);
    this.scene.add(this.courseGates);
    this.world3d.setReduceFlash(this.settings.reduceFlash);
    this.world3d.setQuality(this.settings.quality);
    this.world3d.setStorm(this.stormOn);
    this.world3d.setGateOpen(this.net.state?.gateOpen ?? false);
    this.applySiteTheme();
    this.remoteBufs.clear();
    this.remoteStride.clear();
    this.vanBuf = new SnapBuf();
    this.cartBuf = new SnapBuf();
    this.enemyBuf = new SnapBuf();
    for (const av of this.avatars.values()) {
      this.scene.remove(av.group);
      av.dispose();
    }
    this.avatars.clear();
    for (const view of this.itemViews.values()) {
      this.scene.remove(view.group);
      view.dispose();
    }
    this.itemViews.clear();
    for (const m of this.markers3d) this.scene.remove(m.mesh);
    this.markers3d = [];
  }

  applyQuality(): void {
    // Tier definitions — renderer knobs here, world knobs in World3D.setQuality:
    //   low    — pixelRatio <= 1 (0.75x DPR), antialias off (construction-time),
    //            denser fog, dust motes off, flicker flattened to steady,
    //            light-cull radius halved (fewer lit pixels per frame)
    //   medium — pixelRatio <= 1.25, everything else on
    //   high   — full devicePixelRatio, everything on (previous default look)
    // Antialias is fixed when the GL context is created: flipping it live
    // would need a new context, so only the pixel ratio responds mid-session.
    const q = this.settings.quality;
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(q === "low" ? Math.min(1, dpr * 0.75) : q === "medium" ? Math.min(1.25, dpr) : dpr);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.density = q === "low" ? 0.03 : 0.021;
    this.renderer.shadowMap.enabled = q === "high";
    this.moon.castShadow = q === "high";
    this.world3d.setQuality(q);
    this.resize();
  }

  resize(): void {
    const canvas = this.renderer.domElement;
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      this.frame(now);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /**
   * Title <-> game handoff. ON: the attract camera owns the view and input
   * listeners are torn down again (typing in the sign-in sheet must never be
   * hijacked). OFF: the loop keeps running — the game camera takes over the
   * moment room state lands; App explicitly stops/starts the loop around the
   * join window itself.
   */
  setAttract(on: boolean): void {
    if (on === this.attractMode) return;
    this.attractMode = on;
    if (on) {
      // A new room must not inherit the previous crew, cargo or interpolation history.
      for (const av of this.avatars.values()) { this.scene.remove(av.group); av.dispose(); }
      for (const view of this.itemViews.values()) { this.scene.remove(view.group); view.dispose(); }
      this.avatars.clear();
      this.itemViews.clear();
      this.target = null;
      this.heldTarget = null;
      this.cameraSeat = 0;
      this.lastPhase = "lobby";
      // the title cinematic is composed around the motel; a session that ended
      // on another site puts the default lot back behind the sign-in panel
      this.swapSite(DEFAULT_MAP_ID);
      this.world3d.setStorm(false);
      this.stormOn = false;
      audio.setRain(false);
      const cs = this.map.cartStart;
      const vs = this.map.vanStart;
      this.cartView.update(cs.x, cs.z, cs.yaw, 0);
      this.vanView.update(vs.x, vs.z, vs.yaw, 0, false, false, performance.now() / 1000);
      this.world3d.resetHideDoors();
      this.world3d.setGateOpen(false);
      if (this.inputInstance) {
        this.input.exitLock();
        this.inputInstance.dispose();
        this.inputInstance = null;
      }
      if (!document.hidden) this.start();
    }
  }

  dispose(): void {
    this.stop();
    this.inputInstance?.dispose();
    this.inputInstance = null;
    this.disposers.forEach((d) => d());
    audio.setRain(false); // ambient loops outlive the engine; drop the storm with it
    this.world3d.setStorm(false);
    this.world3d.dispose();
    this.vanView.dispose();
    this.cartView.dispose();
    this.enemyView.dispose();
    this.workwear.dispose();
    for (const av of this.avatars.values()) av.dispose();
    for (const view of this.itemViews.values()) view.dispose();
    this.contacts.dispose();
    this.moon.shadow.dispose();
    this.renderer.dispose();
  }

  // ------------------------------------------------------------------ actions
  private onAction(a: ActionKind): void {
    const st = this.net.state;
    if (!st) return;
    const me = st.players.get(this.net.sid);
    if (!me || !["arrive", "scavenge", "escape"].includes(st.phase)) return;
    if (me.dead || me.downed) return;

    switch (a) {
      case "grabRelease":
        if (me.carrying) {
          this.net.act("release", { thrown: this.input.frame().sprint });
        } else {
          this.scanTarget(st, me);
          if (this.target?.kind !== "item" && this.target?.kind !== "itemHands") break;
          // hands-grab works for anything reachable (heavies need it)
          this.net.act("grab", { id: this.target.id });
        }
        break;
      case "throwItem":
        if (me.carryBody) this.net.act("dropBody");
        else if (me.carrying) this.net.act("release", { thrown: true });
        else if (me.slots[me.slotSel]) this.net.act("dropSlot");
        break;
      case "flashlight":
        this.net.act("flashlight");
        audio.click();
        break;
      case "slot0":
      case "slot1":
      case "slot2": {
        const i = Number(a.slice(-1));
        if (st.phase !== "lobby" && st.phase !== "results") this.net.act("slot", { i });
        break;
      }
      case "ping": {
        // ping a few meters ahead along the view, or exactly at the targeted object
        const aimed = this.target?.kind === "item" || this.target?.kind === "door" || this.target?.kind === "revive";
        const d = 6;
        const px = aimed ? this.lastTargetPos.x : this.camera.position.x + Math.sin(this.input.yaw) * d;
        const pz = aimed ? this.lastTargetPos.z : this.camera.position.z + Math.cos(this.input.yaw) * d;
        let kind = "ping";
        if (this.target?.kind === "item") kind = "item";
        this.net.act("ping3d", { x: px, z: pz, kind });
        break;
      }
      case "quick0":
      case "quick1":
      case "quick2": {
        const idx = Number(a.slice(-1));
        const msg = QUICK_MESSAGES[idx];
        if (msg) this.net.act("quick", { i: idx });
        break;
      }
      case "interactTap": {
        this.heldTarget = null;
        this.scanTarget(st, me);
        const t = this.target;
        if (me.seat > 0) {
          this.net.act("exitVan"); // exits whichever vehicle (van or cart)
        } else if (t) {
          if (t.kind === "door") this.net.act("door", { id: t.id });
          else if (t.kind === "item") this.net.act("grabSlot", { id: t.id });
          else if (t.kind === "storeSlot") this.net.act("storeSlot");
          else if (t.kind === "vanDoors") this.net.act("vanDoors");
          else if (t.kind === "vanLights") this.net.act("vanLights");
          else if (t.kind === "straps") this.net.act("straps");
          else if (t.kind === "seatDriver") this.net.act("enterVan", { driver: true });
          else if (t.kind === "seat") this.net.act("enterVan", { driver: false });
          else if (t.kind === "cartDriver") this.net.act("enterCart", { driver: true });
          else if (t.kind === "cartSeat") this.net.act("enterCart", { driver: false });
          else if (t.kind === "body") this.net.act("liftBody", { sid: t.id });
          else if (t.kind === "loadBody") this.net.act("loadBody");
          else if (t.kind === "hide") this.net.act("hide", { spot: t.id });
          else if (t.kind === "hidden") this.net.act("hide", { out: true });
          else if (t.kind === "revive" || t.kind === "install") this.heldTarget = t;
        }
        break;
      }
      case "horn":
        this.net.act("horn");
        break;
      case "exitVan":
        this.net.act("exitVan");
        break;
    }
  }

  private lastTargetPos = { x: 0, z: 0 };

  // ------------------------------------------------------------------ events
  handleEvent(e: Ev): void {
    const st = this.net.state;
    const cam = { x: this.camera.position.x, z: this.camera.position.z, yaw: this.input.yaw };
    switch (e.t) {
      case "grab":
        if (e.by === this.net.sid) {
          audio.grab();
          const grabbed = st?.items.get(String(e.item));
          // picked up the second handle of a heavy? tell them they're teamed up
          if (grabbed?.h1 === this.net.sid) {
            this.store.toast("You've got the other end — walk together", "good");
          }
        } else {
          // a teammate's grab is a world cue at their feet, not UI feedback
          const grabber = st?.players.get(String(e.by));
          if (grabber) audio.playEventAt("grab", grabber.x, grabber.z, cam);
        }
        this.popItem(String(e.item));
        break;
      case "drop": {
        // the server stamps drops with position + weight class (x/z/heavy):
        // play the cue at the item itself, no def-table or camera fallbacks
        audio.playEventAt(e.heavy ? "dropHeavy" : "drop", Number(e.x ?? 0), Number(e.z ?? 0), cam);
        break;
      }
      case "stow": {
        if (e.by === this.net.sid) {
          audio.grab();
          this.store.toast(`Stowed: ${ITEM_DEFS[String(e.def)]?.name ?? "loot"}`, "good");
        } else {
          const p = st?.players.get(String(e.by));
          if (p) audio.playEventAt("grab", p.x, p.z, cam);
        }
        this.popItem(String(e.item));
        break;
      }
      case "unstow": {
        if (e.by === this.net.sid) audio.grab();
        this.popItem(String(e.item));
        break;
      }
      case "bought": {
        if (e.sid === this.net.sid) {
          audio.quotaDing();
          const name = e.item === "coffee" ? "Truck stop coffee" : "Torchlight flashlight";
          this.store.toast(`Bought ${name} — $${e.price} (change $${e.budget})`, "good");
        }
        break;
      }
      case "deny": {
        if (e.sid !== this.net.sid) break;
        if (e.k === "packFull") this.store.toast("Pack full — 3 slots occupied", "warn");
        else if (e.k === "noFlashlight") this.store.toast("No flashlight — the gas station sells them before the shift", "warn");
        else if (e.k === "movingExit") this.store.toast("Slow down before getting out", "warn");
        else if (e.k === "blockedExit") this.store.toast("No room to get out. Move the vehicle away from the obstacle.", "warn");
        else if (e.k === "broke") this.store.toast("Not enough gas-station money", "warn");
        break;
      }
      case "ring":
        // noisy cargo jingles while carried; the payload carries its position
        audio.playEventAt("bell", Number(e.x ?? 0), Number(e.z ?? 0), cam);
        break;
      case "stored": {
        // my own credit stays a non-positional UI ding; a teammate's store is
        // a world cue at their position (one physical event, one sound)
        const credited = Array.isArray(e.by) ? (e.by as string[]) : [];
        const mate = credited.find((s) => s !== this.net.sid);
        if (credited.includes(this.net.sid) || !mate) {
          audio.stored();
        } else {
          const storer = st?.players.get(mate);
          if (storer) audio.playEventAt("store", storer.x, storer.z, cam);
        }
        if (Number(e.value) > 0) {
          this.store.toast(`+$${e.value} secured`, "good");
          this.spawnFloater(`+$${e.value}`, Number(e.x ?? 0) || this.camera.position.x, Number(e.z ?? 0) || this.camera.position.z);
        }
        break;
      }
      case "damage":
        audio.glass();
        if (Number(e.lost) > 0) this.store.toast(`-${Math.round(Number(e.lost))} ${e.cause === "bump" ? "(cargo banged up)" : "(broke something)"}`, "warn");
        break;
      case "door": {
        const door = this.map.doors.find((def) => def.id === e.id);
        if (door) audio.playEventAt("door", door.cx, door.cz, cam);
        break;
      }
      case "vanDoors":
        audio.vanDoor();
        break;
      case "vanLights":
        audio.click();
        break;
      case "straps":
        audio.click();
        this.store.toast(e.on ? "Cargo strapped down" : "Straps released", "info");
        break;
      case "bang": {
        audio.playEventAt("bang", Number(e.x ?? 0), Number(e.z ?? 0), cam);
        this.shake(0.25);
        const bx = Number(e.x ?? 0);
        const bz = Number(e.z ?? 0);
        const near = dist2d(this.predictor.body.x, this.predictor.body.z, bx, bz);
        if (near < 7 && this.bangToastCd <= 0) {
          this.bangToastCd = 4;
          this.store.toast("IT'S FORCING A DOOR — hold it or run!", "warn");
        }
        this.caption("(BANG — a door is being forced open)");
        break;
      }
      case "hurt":
        if (e.sid === this.net.sid) {
          audio.hurt();
          // damage-direction wedge: bearing to the source in screen space.
          // The camera's screen-right is world -X at yaw 0 (right-handed
          // three.js), so the signed SCREEN angle is -(atan2(dx, dz) - yaw):
          // positive = source to the right = clockwise CSS rotation.
          // Positionless causes carry no sx/sz and leave dmgDir untouched.
          if (typeof e.sx === "number" && typeof e.sz === "number") {
            const dx = Number(e.sx) - this.predictor.body.x;
            const dz = Number(e.sz) - this.predictor.body.z;
            const rel = -(Math.atan2(dx, dz) - this.input.yaw);
            this.store.set({ damageFlash: 1, dmgDir: Math.atan2(Math.sin(rel), Math.cos(rel)) });
          } else {
            this.store.set({ damageFlash: 1 });
          }
          this.shake(0.5);
        }
        break;
      case "strike":
        this.shake(0.8);
        audio.bump(9);
        this.impactHitStop();
        this.caption("(heavy impact — something was hit)");
        break;
      case "down":
        audio.down();
        if (e.sid === this.net.sid) this.store.toast("You are DOWN — a teammate can help you up", "warn");
        else this.store.toast("Teammate down!", "warn");
        this.caption(e.sid === this.net.sid ? "(you are down — breathing hard)" : "(a coworker just went down)");
        break;
      case "die":
        if (e.sid === this.net.sid) this.store.toast("You did not make it. Spectating…", "warn");
        break;
      case "revive":
        audio.revive();
        this.store.toast("Teammate back on their feet", "good");
        break;
      case "install":
        audio.quotaDing();
        this.store.toast("Distributor installed — van can run again", "good");
        break;
      case "gate":
        audio.gate();
        this.store.toast("EXIT GATE OPEN — get everyone to the van", "good");
        this.caption("(the exit gate grinds open)");
        break;
      case "escalate":
        audio.escalate();
        this.store.toast("Something out there is getting bolder…", "warn");
        this.caption("(something out there is getting bolder)");
        break;
      case "bump":
        audio.bump(Number(e.v ?? 5));
        this.shake(clamp01(Number(e.v ?? 5) / 14));
        break;
      case "horn":
        audio.horn();
        break;
      case "leaveWarn":
        this.store.set({ leaveWarn: Number(e.outside ?? 0) });
        this.store.toast(`${e.outside} teammate(s) still out there! Press W again to leave them.`, "warn");
        break;
      case "leaveBlock": {
        const nick = st?.players.get(String(e.sid ?? ""))?.nick ?? "the driver";
        if (e.k === "body") {
          this.store.toast(`The van won't leave: ${nick}'s body is still out there — bring it back.`, "warn");
          this.caption(`(${nick}'s body is still on the lot — the van will not leave without it)`);
        } else {
          this.store.toast(`The van won't leave: ${nick} (exit driver) is DOWN — stabilize them.`, "warn");
          this.caption(`(${nick} is down — the van will not leave without them)`);
        }
        break;
      }
      case "course": {
        const stage = Number(e.stage ?? 0);
        if (stage >= 3) {
          audio.quotaDing();
          this.store.toast("Last gate — park it at the ring", "good");
        } else {
          audio.bell();
          this.store.toast(`Checkpoint ${stage}/3`, "good");
        }
        this.caption(`(checkpoint ${stage} of 3)`);
        break;
      }
      case "courseDriver": {
        const nick = st?.players.get(String(e.sid ?? ""))?.nick ?? "?";
        this.store.toast(`${nick} takes the wheel`, "info");
        break;
      }
      case "courseAuto":
        this.store.toast("Nobody driving — the van's bringing itself in", "warn");
        this.caption("(the van is driving itself in — hang on)");
        break;
      case "arrived": {
        // the server's say() line already toasts the park + dead cap; here we
        // only dress the moment (clunk + caption)
        audio.vanDoor();
        this.caption("(the van parks — the engine dies with a clunk)");
        break;
      }
      case "bodyLift": {
        if (e.by === this.net.sid) {
          audio.grab();
          this.store.toast("Body on your shoulders — slow, loud, worth it", "info");
        } else {
          const lifter = st?.players.get(String(e.by));
          if (lifter) audio.playEventAt("grab", lifter.x, lifter.z, cam);
        }
        break;
      }
      case "bodyDrop":
        audio.playEventAt("dropHeavy", this.predictor.body.x, this.predictor.body.z, cam);
        break;
      case "bodyLoaded":
        audio.vanDoor();
        this.store.toast("Body brought home", "good");
        this.caption("(a body is loaded into the van)");
        break;
      case "toast":
        this.store.toast(String(e.msg ?? ""), "info");
        break;
      case "ping3d":
        this.spawnMarker(Number(e.x), Number(e.z), String(e.kind));
        break;
      case "quick":
        this.store.toast(`${st?.players.get(String(e.sid))?.nick ?? "?"}: ${e.msg}`, "info");
        if (e.sid !== this.net.sid) this.spawnBubble(String(e.sid), String(e.msg));
        break;
      case "slip": {
        if (e.by === this.net.sid) this.store.toast("It slipped! Watch the leash", "warn");
        // the yank-and-thud is a world cue for everyone; for the fumbler it
        // fires at their own position, so it reads as full-volume feedback
        const fumbler = st?.players.get(String(e.by));
        if (fumbler) audio.playEventAt("slip", fumbler.x, fumbler.z, cam);
        break;
      }
      case "seat":
        if (e.cabSide === -1 || e.cabSide === 1) {
          this.vanView.swingCabDoor(e.cabSide);
          if (st) {
            const point = e.cabSide === -1 ? VAN.DRIVER_POINT : VAN.PASSENGER_POINT;
            const door = vanLocalToWorld(st.van, point.x, point.z);
            audio.playEventAt("door", door.x, door.z, cam);
          }
        }
        break;
      case "hide": {
        const dragged = !e.on && e.dragged === true;
        if (e.sid === this.net.sid) {
          if (dragged) this.store.toast("It DRAGGED you out of there!", "warn");
          else {
            // lid clunk plus a body-of-cloth rustle, both ways in/out
            audio.vanDoor();
            audio.rustle();
          }
          if (e.on) this.store.toast("Tucked in. Stay quiet and it'll pass you by", "info");
        }
        if (dragged) {
          // busted: the Caretaker hauled them out of the junker — thump + scrape from the car
          const p = st?.players.get(String(e.sid));
          if (p) audio.playEventAt("drag", p.x, p.z, cam);
        }
        break;
      }
      case "prog":
        if (e.sid === this.net.sid && (Number(e.v) === 0 || this.heldTarget?.kind === e.k)) {
          this.store.set({ progress: clamp01(Number(e.v)), progressKind: String(e.k) });
        }
        break;
      case "results":
        audio.resultsJingle(e.outcome === "escaped");
        break;
      case "roomError":
        this.store.toast(`Room error: ${e.msg ?? ""}`, "warn");
        break;
      default:
        break;
    }
    void cam;
  }

  private spawnMarker(x: number, z: number, kind: string): void {
    const g = new THREE.Group();
    const color = kind === "danger" ? 0xff5044 : kind === "item" ? 0xffd268 : 0x7fd4ff;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 3, 8, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    );
    beam.position.y = 1.5;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.62, 22),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    g.add(beam, ring);
    g.position.set(x, 0, z);
    this.scene.add(g);
    this.markers3d.push({ mesh: g, until: performance.now() + 6000 });
    if (this.markers3d.length > 10) {
      const old = this.markers3d.shift()!;
      this.scene.remove(old.mesh);
    }
  }

  private bubbleSprites = new Map<string, { sprite: THREE.Sprite; until: number }>();

  private spawnBubble(sid: string, text: string): void {
    const st = this.net.state;
    const p = st?.players.get(sid);
    const av = this.avatars.get(sid);
    if (!p || !av) return;
    const existing = this.bubbleSprites.get(sid);
    if (existing) this.scene.remove(existing.sprite);
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgba(10,14,20,0.8)";
    ctx.fillRect(0, 8, 256, 44);
    ctx.strokeStyle = "#7fd4ff";
    ctx.strokeRect(0, 8, 256, 44);
    ctx.font = "bold 26px monospace";
    ctx.fillStyle = "#cfe8ff";
    ctx.textAlign = "center";
    ctx.fillText(text, 128, 40);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthTest: false }));
    sprite.scale.set(2.2, 0.55, 1);
    sprite.position.set(0, 2.7, 0);
    av.group.add(sprite);
    this.bubbleSprites.set(sid, { sprite, until: performance.now() + 3000 });
  }

  shake(amount: number): void {
    if (this.settings.shake) this.shakeAmount = Math.min(1, this.shakeAmount + amount);
  }

  // ------------------------------------------------------------ feel helpers
  /** How far behind the newest state the interpolated entities render: the
   *  network's 120 ms jitter buffer, or one tick for a local sim (see
   *  LOCAL_INTERP_DELAY_MS for why one tick and not zero). */
  private get interpDelayMs(): number {
    return this.net.localSolo ? LOCAL_INTERP_DELAY_MS : INTERP_DELAY_MS;
  }

  /** Caretaker strike: 90 ms of hit-stop + a lens punch. The world's
   *  interpolated entities freeze on the pinned patch time while input and
   *  prediction keep flowing — the hit READS before the hurt. */
  impactHitStop(): void {
    const now = performance.now();
    this.hitstopUntil = now + 90;
    this.hitstopPinAt = now - this.interpDelayMs;
    this.fovPunch = 1;
  }

  /** Queue a scale-pop on an item view (grab/stow/drop feedback). */
  popItem(id: string): void {
    this.itemPops.set(id, performance.now() + 220);
  }

  /** Accessibility caption for a critical audio cue (rendered by the HUD). */
  caption(text: string): void {
    if (this.settings.captions) this.store.caption(text);
  }

  /** World → screen for floating value labels; falls back to the crosshair. */
  private spawnFloater(text: string, wx: number, wz: number): void {
    const v = new THREE.Vector3(wx, 1.4, wz).project(this.camera);
    if (v.z > 1) return; // behind the camera — skip rather than mirror
    const w = this.renderer.domElement.clientWidth || window.innerWidth;
    const h = this.renderer.domElement.clientHeight || window.innerHeight;
    const x = (v.x * 0.5 + 0.5) * w;
    const y = (-v.y * 0.5 + 0.5) * h;
    const id = this.floaterId++;
    this.floaters.set(id, { text, x, y, until: performance.now() + 1500 });
    this.floatersRev++;
    this.pushFloaters();
  }

  private pushFloaters(): void {
    const now = performance.now();
    for (const [id, f] of this.floaters) {
      if (now > f.until) {
        this.floaters.delete(id);
        this.floatersRev++;
      }
    }
    // React must not re-render every frame for these: only push on an actual
    // change (spawn or expiry), the CSS animation owns the motion in between
    if (this.floatersRev !== this.floatersPushed) {
      this.floatersPushed = this.floatersRev;
      this.store.setFloaters(
        [...this.floaters.entries()].map(([id, f]) => ({ id, text: f.text, x: f.x, y: f.y })),
      );
    }
  }

  // ------------------------------------------------------------------ targeting
  private scanTarget(st: RoomState, me: PlayerState): void {
    const fwd = { x: Math.sin(this.input.yaw), z: Math.cos(this.input.yaw) };
    const px = this.predictor.renderX();
    const pz = this.predictor.renderZ();
    // target against the SITE THE ROOM PLAYS ON (not whatever is on screen):
    // prompts must match the server's doors, walls and hide spots exactly
    const map = mapById(st.mapId);
    const closedDoors = map.doors.filter((d) => !st.doors.get(d.id)?.open).map(doorAabb);
    const pickupBlockers = map.losBlockers.concat(closedDoors);
    let best: (TargetInfo & { score: number; pos: { x: number; z: number } }) | null = null;
    const consider = (t: TargetInfo, x: number, z: number, range: number, weight = 1, minDot = 0.55) => {
      const dx = x - px;
      const dz = z - pz;
      const d = Math.hypot(dx, dz);
      if (d > range) return;
      // Match the server's walls-only pickup rule. Loot behind a closed
      // door must not steal that door's E prompt and produce a rejected grab.
      if (t.kind === "door") {
        const blockers = map.losBlockers.concat(
          map.doors.filter((d) => d.id !== t.id && !st.doors.get(d.id)?.open).map(doorAabb),
        );
        if (!hasLineOfSight(px, pz, x, z, blockers)) return;
      } else if (!hasLineOfSight(px, pz, x, z, pickupBlockers)) return;
      const dot = d < 0.01 ? 1 : (dx * fwd.x + dz * fwd.z) / d;
      if (dot < minDot && d > 0.55) return;
      const score = dot * weight * 2 - d * 0.08;
      if (!best || score > best.score) best = { ...t, score, pos: { x, z } };
    };

    if (me.seat > 0 || me.dead || me.downed || !["scavenge", "escape"].includes(st.phase)) {
      this.target = null;
      return;
    }

    if (me.hidden) {
      this.target = { kind: "hidden", id: "self", label: "Hidden — move or press E to climb out" };
      return;
    }

    for (const [id, it] of st.items) {
      if (it.state === 2 || it.state === 3 || it.state === 4) continue;
      const def = ITEM_DEFS[it.defId];
      if (!def) continue;
      if (me.carryBody) break;
      const mine = me.carrying === id;
      if (it.state === 1 && !mine) {
        const handleFree = def.twoHandle && !it.h1;
        if (!handleFree) continue;
        if (me.carrying) continue;
        consider({ kind: "itemHands", id, label: `Take second handle — ${def.name}` }, it.x, it.z, PLAYER.GRAB_RANGE + def.radius);
        continue;
      }
      if (it.state === 0) {
        // E stows small loot straight into the pack; heavy cargo stays a
        // hands job (LMB) — two-handle stuff never fits a body slot
        if (stowable(def) && [...me.slots].some((slot) => !slot)) {
          consider({ kind: "item", id, label: `Stow ${def.name} ($${it.value})` }, it.x, it.z, PLAYER.GRAB_RANGE + def.radius);
        } else if (!me.carrying) {
          const hint = stowable(def) ? " · pack full" : "";
          consider({ kind: "itemHands", id, label: `Grab ${def.name} ($${it.value})${hint}` }, it.x, it.z, PLAYER.GRAB_RANGE + def.radius);
        }
      }
    }

    // junker hiding spots
    if (!me.carrying && !me.carryBody) {
      for (const s of map.hideSpots) {
        if ([...st.players.values()].some((p) => p.hidden && Math.hypot(p.x - s.x, p.z - s.z) < 1)) continue;
        consider(
          { kind: "hide", id: s.id, label: s.kind === "trunk" ? "Fold yourself into the trunk" : "Hide in the sedan" },
          s.standX, s.standZ, HIDE.STAND_RANGE, 0.8,
        );
      }
    }

    // doors
    for (const ds of st.doors.values()) {
      const def = map.doors.find((d) => d.id === ds.id);
      if (!def) continue;
      const a = doorAabb(def);
      const cx = (a.x0 + a.x1) / 2;
      const cz = (a.z0 + a.z1) / 2;
      consider({ kind: "door", id: def.id, label: ds.open ? "Close door" : "Open door" }, cx, cz, PLAYER.INTERACT_RANGE + 0.4, 0.9);
    }

    // van interactions. The rear bay is one physical spot but TWO intents
    // (open doors / board / load) used to fight over the same target slot, so
    // E flipped doors when you meant to climb in. Split: while the doors are
    // closed the rear point is the door toggle; once open it belongs to
    // boarding/loading and either swung-out handle closes the doors.
    const van = st.van;
    const vcos = Math.cos(van.yaw);
    const vsin = Math.sin(van.yaw);
    const toWorld = (lx: number, lz: number) => ({ x: van.x + lx * vcos + lz * vsin, z: van.z - lx * vsin + lz * vcos });
    const rear = toWorld(VAN.DOOR_POINT.x, VAN.DOOR_POINT.z);
    const strap = toWorld(VAN.STRAP_POINT.x, VAN.STRAP_POINT.z);
    const enginePt = toWorld(VAN.ENGINE_POINT.x, VAN.ENGINE_POINT.z);
    const cabSide = vanWorldToLocal(van, px, pz).x;
    if (Math.abs(van.speed) <= 0.5 && van.doorsOpen) {
      for (const handle of vanRearHandles(van)) {
        consider({ kind: "vanDoors", id: "van", label: "Close van doors" }, handle.x, handle.z, VAN.INTERACT_RANGE, 0.92, 0.78);
      }
    } else if (Math.abs(van.speed) <= 0.5) {
      consider({ kind: "vanDoors", id: "van", label: "Open van doors" }, rear.x, rear.z, VAN.INTERACT_RANGE, 1.0);
    }
    consider({ kind: "vanLights", id: "van", label: van.lightsOn ? "Kill headlights" : "Headlights on" }, enginePt.x, enginePt.z, PLAYER.INTERACT_RANGE + 0.6, 0.8);
    if (van.cargo.length > 0) {
      consider({ kind: "straps", id: "van", label: van.strapped ? "Release cargo straps" : "Strap down cargo" }, strap.x, strap.z, VAN.INTERACT_RANGE, 0.95);
    }
    if (!me.carrying && !me.carryBody && Math.abs(van.speed) <= 0.5) {
      // loading the pack takes priority over boarding at the same spot: the
      // active slot's item reads as the action, empty pack = climb in
      const activeItem = me.slots[me.slotSel] ? st.items.get(me.slots[me.slotSel]!) : undefined;
      if (van.doorsOpen && activeItem && activeItem.state === 4) {
        const def = ITEM_DEFS[activeItem.defId];
        if (def) consider({ kind: "storeSlot", id: "van", label: `Load ${def.name} into the van` }, rear.x, rear.z, VAN.INTERACT_RANGE, 1.15);
      }
      if (!van.driver && cabSide < 0) {
        const driverDoor = toWorld(VAN.DRIVER_POINT.x, VAN.DRIVER_POINT.z);
        consider({ kind: "seatDriver", id: "van", label: "Take the wheel" }, driverDoor.x, driverDoor.z, VAN.INTERACT_RANGE, 1.05);
      }
      const passengers = [...st.players.values()].filter((p) => SEAT.isVan(p.seat) && p.seat > 1).length;
      if (passengers < 3) {
        if (cabSide > 0) {
          const passengerDoor = toWorld(VAN.PASSENGER_POINT.x, VAN.PASSENGER_POINT.z);
          consider({ kind: "seat", id: "van", label: "Board van — passenger" }, passengerDoor.x, passengerDoor.z, VAN.INTERACT_RANGE);
        }
        if (van.doorsOpen) consider({ kind: "seat", id: "van", label: "Board van — passenger" }, rear.x, rear.z, VAN.INTERACT_RANGE);
      }
    }

    // golf cart: open buggy, step up from either side while stopped
    {
      const cart = st.cart;
      const ccos = Math.cos(cart.yaw);
      const csin = Math.sin(cart.yaw);
      const cartSeat = (i: number) => ({
        x: cart.x + CART.SEATS[i]!.x * ccos + CART.SEATS[i]!.z * csin,
        z: cart.z - CART.SEATS[i]!.x * csin + CART.SEATS[i]!.z * ccos,
      });
      if (!me.carrying && !me.carryBody && Math.abs(cart.speed) <= 0.5) {
        const passengerTaken = [...st.players.values()].some((p) => p.seat === SEAT.CART_PASSENGER);
        if (!cart.driver) {
          const s = cartSeat(0);
          consider({ kind: "cartDriver", id: "cart", label: "Drive the golf cart" }, s.x, s.z, CART.INTERACT_RANGE, 1.0);
        }
        if (!passengerTaken) {
          const s = cartSeat(1);
          consider({ kind: "cartSeat", id: "cart", label: "Ride shotgun — golf cart" }, s.x, s.z, CART.INTERACT_RANGE, 0.95);
        }
      }
    }

    // dead-body recovery: lift a fallen coworker (E), or load the one you're
    // hauling through the open rear doors
    if (me.carryBody) {
      if (van.doorsOpen && Math.abs(van.speed) <= 0.5) {
        consider({ kind: "loadBody", id: "van", label: "Load the body into the van" }, rear.x, rear.z, VAN.INTERACT_RANGE, 1.15);
      }
    } else if (!me.carrying) {
      for (const [sid2, p] of st.players) {
        if (!p.dead || p.bodyVan) continue;
        if ([...st.players.values()].some((o) => o.carryBody === sid2)) continue;
        consider({ kind: "body", id: sid2, label: `Carry ${p.nick}'s body home` }, p.x, p.z, PLAYER.INTERACT_RANGE + 0.2, 1.25);
      }
    }

    // install prompt when carrying the part near the engine
    if (me.carrying) {
      const carried = st.items.get(me.carrying);
      if (carried?.defId === "distributor" && !van.partInstalled) {
        const d = dist2d(px, pz, enginePt.x, enginePt.z);
        if (d < VAN.INSTALL_RANGE && hasLineOfSight(px, pz, enginePt.x, enginePt.z, pickupBlockers)) {
          this.target = { kind: "install", id: me.carrying, label: "Install distributor" };
          this.lastTargetPos = enginePt;
          return;
        }
      }
    }

    // revive prompt
    for (const [sid2, p] of st.players) {
      if (p.downed && !p.dead && p.connected && sid2 !== this.net.sid && hasLineOfSight(px, pz, p.x, p.z, pickupBlockers)) {
        consider({ kind: "revive", id: sid2, label: `Pick up ${p.nick}` }, p.x, p.z, PLAYER.INTERACT_RANGE, 1.4);
      }
    }

    if (best) {
      const b = best as { kind: string; id: string; label: string; pos: { x: number; z: number } };
      this.target = { kind: b.kind, id: b.id, label: b.label };
      this.lastTargetPos = b.pos;
    } else {
      this.target = null;
    }
  }

  // ------------------------------------------------------------------ frame
  private frame(now: number): void {
    try {
      this.frameInner(now);
    } catch (e) {
      // Failure isolation is attract-only: a thrown frame mid-game keeps
      // today's loud-crash behavior so bugs stay visible.
      if (!this.attractMode || this.net.state) throw e;
      console.warn("[laststop] attract render failed; title falls back to the static backdrop", e);
      this.onAttractFail?.();
      this.stop();
    }
  }

  private frameInner(now: number): void {
    const frameSeconds = (now - this.lastFrame) / 1000 || 0.016;
    const dt = Math.min(0.05, Math.max(0, frameSeconds));
    this.lastFrame = now;
    const t = now / 1000;
    // Local solo clamps its own catch-up (LOCAL_MAX_FRAME_S): the sim must
    // keep wall-clock time on slow frames like the real server does. Its
    // input is handed over FIRST, so the ticks here and the predictor in
    // stepSelf integrate the same input over the same frame, and a fresh
    // patch is stamped at the tick boundary itself — the interpolation
    // buffers extrapolate across the remainder instead of lagging a frame.
    const local = this.net.localSolo;
    if (local) this.feedLocalInput();
    if (this.net.advanceLocal(frameSeconds)) this.lastPatchAt = local ? now - local.remainder * 1000 : now;
    const st = this.net.state;

    this.fpsAcc += Math.max(0, frameSeconds);
    this.fpsN++;
    if (this.bangToastCd > 0) this.bangToastCd -= dt;
    this.store.pruneToasts();

    if (st) {
      // the room plays on another site than the one on screen (solo site
      // rotation, or the host's pick): rebuild the lot before anything reads it
      if (st.mapId && st.mapId !== this.map.id) this.swapSite(st.mapId);
      // The engine boots before any room exists (attract mode), so the
      // patch-timestamp subscription the interpolation buffers rely on is
      // attached the first time a room appears — and re-attached if a
      // reconnect swaps in a fresh room instance.
      if (this.net.room && this.watchedRoom !== this.net.room) {
        this.watchedRoom = this.net.room;
        this.net.room.onStateChange(() => {
          this.lastPatchAt = performance.now();
        });
      }
      const me = st.players.get(this.net.sid);
      if (me) {
        this.stepSelf(dt, st, me, frameSeconds);
        this.scanTarget(st, me);
      }
      this.syncEntities(dt, st, t, now);
      this.world3d.setBlackout((st.phase === "scavenge" || st.phase === "escape") && [...st.modifiers].includes("blackout"));
      this.updateCourseGates(st, t);
      this.world3d.update(dt, t);
      this.world3d.applyGate(dt);
      this.world3d.cullLights(this.camera.position);
      this.updateEnemyAudio(st, dt);
    } else {
      // No room yet (attract mode + the join window): the lot runs its
      // ambient life — flicker, fan, sign sway — with no storm, no players
      // and no Caretaker. The van sits at its lot spawn, engine cold.
      const vs = this.map.vanStart;
      const cs = this.map.cartStart;
      this.vanView.update(vs.x, vs.z, vs.yaw, 0, false, false, t, dt);
      this.cartView.update(cs.x, cs.z, cs.yaw, 0, dt);
      this.enemyView.group.visible = false;
      this.courseGates.visible = false;
      this.world3d.setBlackout(false);
      this.world3d.update(dt, t);
      this.world3d.applyGate(dt);
      this.world3d.cullLights(this.camera.position);
    }

    this.updateCamera(dt, t, st, now);
    this.updateMarkers(dt);

    // decay UI flashes
    if (this.store.state.damageFlash > 0) {
      const flash = Math.max(0, this.store.state.damageFlash - dt * 1.6);
      // the damage-direction wedge lives exactly as long as the flash
      this.store.set(flash > 0 ? { damageFlash: flash } : { damageFlash: 0, dmgDir: null });
    }
    if (this.shakeAmount > 0) this.shakeAmount = Math.max(0, this.shakeAmount - dt * 2.4);
    if (this.fovPunch > 0) this.fovPunch = Math.max(0, this.fovPunch - dt * 4.5);
    this.pushFloaters();

    this.contacts.begin(this.map);
    const van = this.vanView.group;
    const cart = this.cartView.group;
    this.contacts.add(van.position.x, van.position.z, 2.5, 5.3, van.rotation.y);
    this.contacts.add(cart.position.x, cart.position.z, 1.6, 2.5, cart.rotation.y);
    const enemy = this.enemyView.group;
    if (enemy.visible) this.contacts.add(enemy.position.x, enemy.position.z, 1.2, 0.95, enemy.rotation.y);
    if (st) {
      for (const [sid, avatar] of this.avatars) {
        const player = st.players.get(sid);
        if (!player || player.hidden || player.seat || player.y > 0.45) continue;
        const pos = avatar.group.position;
        this.contacts.add(pos.x, pos.z, 0.78, player.downed || player.dead ? 1.7 : 0.64, avatar.group.rotation.y);
      }
      for (const item of this.itemViews.values()) {
        const pos = item.group.position;
        if (item.group.visible && pos.y < 1) this.contacts.add(pos.x, pos.z, 0.68, 0.58);
      }
    }
    this.renderer.render(this.scene, this.camera);

    // HUD push at ~12 Hz
    this.hudTimer -= dt;
    if (this.hudTimer <= 0 && st) {
      this.hudTimer = 0.08;
      this.pushHud(st);
    }
  }

  /** The held-interact target only lives while E is held by a player who can
   *  act: dropping it here is what tells the sim (via the next input packet)
   *  that the hold ended. */
  private refreshHold(st: RoomState, me: PlayerState, fi: FrameInput): void {
    const playing = st.phase === "arrive" || st.phase === "scavenge" || st.phase === "escape";
    if (!fi.interact || !playing || me.seat || me.dead || me.downed || me.hidden) {
      if (this.heldTarget || this.store.state.progress) {
        this.heldTarget = null;
        this.store.set({ progress: 0, progressKind: "" });
      }
    }
  }

  /** One frame's input snapshot: what the wire carries in a network room and
   *  what the local sim is handed at the top of the frame. */
  private inputPacket(fi: FrameInput, playing: boolean, seat: number, seq: number): Record<string, unknown> {
    return {
      mx: fi.mx,
      mz: fi.mz,
      yaw: fi.yaw,
      pitch: fi.pitch,
      sprint: fi.sprint,
      jump: playing && seat === 0 && fi.jump,
      brake: playing && seat > 0 && fi.brake,
      interact: !!this.heldTarget,
      interactTarget: this.heldTarget?.id ?? "",
      interactKind: this.heldTarget?.kind ?? "",
      stabilize: fi.stabilize,
      seq,
    };
  }

  /** Local solo only, at the very top of the frame BEFORE the sim ticks: no
   *  wire, no send cadence — every frame's input reaches the sim at once.
   *  (The 20 Hz cadence quantized its timeline and made every direction
   *  change swim; feeding after the tick added a frame of steering lag.) */
  private feedLocalInput(): void {
    const st = this.net.state;
    const me = st?.players.get(this.net.sid);
    if (!st || !me) return;
    const fi = this.input.frame();
    const playing = st.phase === "arrive" || st.phase === "scavenge" || st.phase === "escape";
    this.refreshHold(st, me, fi);
    this.net.sendInput(this.inputPacket(fi, playing, me.seat, this.sendSeq));
  }

  private stepSelf(dt: number, st: RoomState, me: PlayerState, frameSeconds: number): void {
    const local = this.net.localSolo;
    const fi = this.input.frame();
    // (a local sim was already fed this frame's input, hold state included)
    if (!local) this.refreshHold(st, me, fi);
    if (st.phase === "lobby" || st.phase === "briefing" || st.phase === "results") {
      // lobby/briefing/results: the server teleports the crew at phase flips —
      // keep stepping the predictor here and reconcile slingshots the body
      // across the map for seconds after spawn-in. Pin to the authoritative
      // spot. (The drive-in is NOT in this list: a rider who hops out of the
      // moving van onto the road predicts normally.)
      this.predictor.reset(me.x, me.z, me.yaw);
      this.input.jumpQueued = false;
    } else if (me.seat > 0 || me.downed || me.dead || me.hidden) {
      // no local walking sim; follow authoritative position
      this.predictor.reset(me.x, me.z, me.yaw);
      this.input.jumpQueued = false;
    } else {
      const speed = this.predictor.speedFor(st, this.net.sid, fi);
      // gates the stop-slide (server parity): hauling cargo OR a body
      this.predictor.carrying = me.carrying || me.carryBody;
      if (local) {
        // same thread: the sim ticked at the top of THIS frame loop on this
        // frame's input, so its body is fact — finish the frame up to the
        // tick, adopt it, cover the remainder (no 20 %-per-tick drag, no ack
        // to wait for; see LocalSolo.track). The frame's real length, not the
        // 0.05 s feel clamp, so slow frames still move the body full speed.
        local.track(this.predictor, frameSeconds, fi, speed);
      } else {
        this.predictor.reconcile(me.x, me.z, me.inputSeq, st.now);
        this.predictor.step(dt, fi, speed);
      }
      // hard contact with a wall/prop: the predictor reports how much velocity
      // the collision resolve stripped this tick — slam it as a soft thud
      this.bumpCd -= dt;
      if (this.predictor.bumpImpulse >= BUMP_MIN_IMPULSE && this.bumpCd <= 0) {
        this.bumpCd = BUMP_COOLDOWN;
        audio.bump(this.predictor.bumpImpulse);
      }
      // footsteps locally
      const v = Math.hypot(this.predictor.body.vx, this.predictor.body.vz);
      this.bobPhase += dt * (v * (me.sprinting ? 3.4 : 2.6));
      const rolling = me.gear > 0 && !me.carrying && !me.carryBody;
      if (v > 1.4 && this.predictor.body.grounded) {
        this.stepAcc += dt * v;
        if (this.stepAcc > (rolling ? 0.95 : me.sprinting ? 2.4 : 1.8)) {
          this.stepAcc = 0;
          if (rolling) {
            const { x, z } = this.predictor.body;
            audio.wheelRoll(me.gear, isIndoorSurface(this.map, x, z));
          } else audio.footstep(me.sprinting);
        }
      }
    }
    // Input ships at 20 Hz, straight over the wire (the old Net interval pump
    // was a second queue that overwrote snapshots between fires). ONE seq
    // counter: the packet's seq tags the predictor's ring, the server acks it
    // back through PlayerState.inputSeq, and reconcile() compares the same
    // instant on both ends instead of racing past the ring's window.
    // Local solo already handed this frame's input over at the top of the
    // frame (feedLocalInput): nothing left to ship.
    if (local) {
      // the jump latch clears once the sim has the press (fed this frame)
      if (fi.jump) this.input.jumpQueued = false;
      return;
    }
    const playing = st.phase === "arrive" || st.phase === "scavenge" || st.phase === "escape";
    this.sendAcc += dt;
    if (this.sendAcc + 1e-9 >= 0.05) {
      this.sendAcc = Math.max(0, this.sendAcc - 0.05);
      this.sendSeq += 1;
      this.predictor.inputSeq = this.sendSeq;
      this.net.sendInput(this.inputPacket(fi, playing, me.seat, this.sendSeq));
      // the jump latch cleared only once a packet has actually carried it —
      // frame() used to eat presses between sends and the server never saw them
      if (fi.jump) this.input.jumpQueued = false;
    }
  }

  private stepAcc = 0;
  private sendAcc = 0;
  private bumpCd = 0;

  private syncEntities(dt: number, st: RoomState, t: number, nowMs: number): void {
    const k = 1 - Math.exp(-12 * dt); // frame-rate independent item smoothing
    // hit-stop pins the interpolation clock: remote crew, the enemy, the van
    // and the cart all hold their last patch pose for the freeze window
    const renderAt = performance.now() < this.hitstopUntil ? this.hitstopPinAt : nowMs - this.interpDelayMs;
    const cam = { x: this.camera.position.x, z: this.camera.position.z, yaw: this.input.yaw };
    // players
    const seen = new Set<string>();
    const renderedRemote = new Map<string, { x: number; z: number; yaw: number }>();
    for (const [sid, p] of st.players) {
      seen.add(sid);
      let av = this.avatars.get(sid);
      if (!av || av.colorIdx !== p.color || av.gear !== p.gear || av.hat !== p.hat || av.nick !== p.nick) {
        if (av) {
          this.scene.remove(av.group);
          av.dispose();
        }
        av = new AvatarView(sid, p.color, p.nick, p.hat, p.gear, this.workwear);
        this.avatars.set(sid, av);
        av.group.traverse(enableShadows);
        this.scene.add(av.group);
      }
      const pose = {
        x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, hidden: p.hidden, dead: p.dead,
        downed: p.downed, seat: p.seat, carrying: p.carrying, carryBody: p.carryBody, flashlight: p.flashlight,
      };
      if (sid === this.net.sid) {
        const px = this.predictor.renderX();
        const pz = this.predictor.renderZ();
        av.update(dt, { ...pose, x: px, z: pz, yaw: this.input.yaw, pitch: this.input.pitch }, t);
        av.hideBody();
      } else {
        // buffered interpolation: render the remote player ~120 ms in the past
        let buf = this.remoteBufs.get(sid);
        if (!buf) {
          buf = new SnapBuf();
          this.remoteBufs.set(sid, buf);
        }
        buf.push(this.lastPatchAt || nowMs, p.x, p.z, p.yaw);
        const s = buf.sample(renderAt) ?? { x: p.x, z: p.z, yaw: p.yaw };
        renderedRemote.set(sid, s);
        av.update(dt, { ...pose, x: s.x, z: s.z, yaw: s.yaw }, t);
        this.updateRemoteAudio(sid, p, s.x, s.z, cam);
      }
    }
    for (const [sid, av] of this.avatars) {
      if (!seen.has(sid)) {
        this.scene.remove(av.group);
        av.dispose();
        this.avatars.delete(sid);
        this.remoteBufs.delete(sid);
        this.remoteStride.delete(sid);
      }
    }
    // items
    const me = st.players.get(this.net.sid);
    const seenItems = new Set<string>();
    for (const [id, it] of st.items) {
      seenItems.add(id);
      let view = this.itemViews.get(id);
      if (view && view.defId !== it.defId) {
        this.scene.remove(view.group);
        view.dispose();
        this.itemViews.delete(id);
        view = undefined;
      }
      if (!view) {
        view = new ItemView(id, it.defId);
        this.itemViews.set(id, view);
        view.group.position.set(it.x, it.y, it.z);
        view.group.traverse(enableShadows);
        this.scene.add(view.group);
      }
      // A dropped pack item can reappear across the map from its last visible pose.
      if (!view.group.visible) view.group.position.set(it.x, it.y, it.z);
      const highlighted = (this.target?.kind === "item" || this.target?.kind === "itemHands") && this.target.id === id;
      let showX: number;
      let showZ: number;
      let showY: number;
      if (it.state === 2 || it.state === 4) {
        // stored in the van / stowed on a body: no world mesh
        view.group.visible = false;
        continue;
      }
      // who is holding this item (if anyone)? players ≤ 4, scan is free
      let holderSid = "";
      for (const [sid, p] of st.players) {
        if (p.carrying === id) { holderSid = sid; break; }
      }
      if (it.h0 && it.h1 && st.players.has(it.h0) && st.players.has(it.h1)) {
        // A shared heavy belongs between both handles, not at either player's nose.
        const hold = (sid: string) => {
          const p = st.players.get(sid)!;
          const pose = sid === this.net.sid
            ? { x: this.predictor.renderX(), z: this.predictor.renderZ(), yaw: this.input.yaw }
            : renderedRemote.get(sid) ?? p;
          return { x: pose.x + Math.sin(pose.yaw) * CARRY.HOLD_DIST, z: pose.z + Math.cos(pose.yaw) * CARRY.HOLD_DIST };
        };
        const a = hold(it.h0);
        const b = hold(it.h1);
        showX = (a.x + b.x) / 2;
        showZ = (a.z + b.z) / 2;
        showY = CARRY.HOLD_Y;
      } else if (me && me.carrying === id) {
        // render the item I'm carrying at MY smoothed hold point (no lag)
        const fx = Math.sin(this.input.yaw);
        const fz = Math.cos(this.input.yaw);
        showX = this.predictor.renderX() + fx * CARRY.HOLD_DIST;
        showZ = this.predictor.renderZ() + fz * CARRY.HOLD_DIST;
        showY = CARRY.HOLD_Y;
      } else if (holderSid && holderSid !== this.net.sid && renderedRemote.has(holderSid)) {
        // carried by a REMOTE crewmate: track their interpolated hold point.
        // The server places the item at the carrier's authoritative position
        // (0 ms behind), so following it raw makes the cargo swim around a
        // carrier that renders ~120 ms in the past.
        const r = renderedRemote.get(holderSid)!;
        const fx = Math.sin(r.yaw);
        const fz = Math.cos(r.yaw);
        showX = r.x + fx * CARRY.HOLD_DIST;
        showZ = r.z + fz * CARRY.HOLD_DIST;
        showY = CARRY.HOLD_Y;
      } else {
        showX = view.group.position.x + (it.x - view.group.position.x) * k;
        showZ = view.group.position.z + (it.z - view.group.position.z) * k;
        showY = it.y;
      }
      view.update({ ...it.toJSON(), x: showX, y: showY, z: showZ } as typeof it, highlighted, t, dt);
      // grab/stow pop: overshoot to 1.3, ease back to 1
      const popUntil = this.itemPops.get(id);
      if (popUntil !== undefined) {
        const now = performance.now();
        if (now > popUntil) {
          this.itemPops.delete(id);
          view.group.scale.setScalar(1);
        } else {
          const u = (popUntil - now) / 220; // 1 → 0
          const s = 1 + 0.3 * (u < 0.35 ? u / 0.35 : (1 - u) / 0.65);
          view.group.scale.setScalar(s);
        }
      }
    }
    for (const [id, view] of this.itemViews) {
      if (!seenItems.has(id)) {
        this.scene.remove(view.group);
        view.dispose();
        this.itemViews.delete(id);
      }
    }
    // van + cart + enemy
    const v = st.van;
    this.vanBuf.push(this.lastPatchAt || nowMs, v.x, v.z, v.yaw);
    const vs = this.vanBuf.sample(renderAt) ?? { x: v.x, z: v.z, yaw: v.yaw };
    this.vanView.update(vs.x, vs.z, vs.yaw, v.speed, v.doorsOpen, v.lightsOn, t, dt, SEAT.isVan(me?.seat ?? 0));
    this.vanView.syncCargo(v.cargo.length, v.strapped, t, v.speed);
    const c = st.cart;
    this.cartBuf.push(this.lastPatchAt || nowMs, c.x, c.z, c.yaw);
    const cs = this.cartBuf.sample(renderAt) ?? { x: c.x, z: c.z, yaw: c.yaw };
    this.cartView.update(cs.x, cs.z, cs.yaw, c.speed, dt, t);
    // pull-away cue: the server eases van.pullT 0 -> 1 when a successful
    // mission starts the drive-off; the 0 crossing fires the engine-start
    // rumble once per mission (latch resets outside escape/results).
    if (st.phase === "escape" || st.phase === "results") {
      const pullT = v.pullT;
      if (pullT > 0 && this.lastPullT <= 0 && !this.pullCued) {
        this.pullCued = true;
        audio.engineStart(vs.x, vs.z, cam);
      }
      this.lastPullT = pullT;
    } else {
      this.lastPullT = 0;
      this.pullCued = false;
    }
    const e = st.enemy;
    this.enemyView.group.visible = st.phase === "scavenge" || st.phase === "escape";
    this.enemyBuf.push(this.lastPatchAt || nowMs, e.x, e.z, e.yaw);
    const es = this.enemyBuf.sample(renderAt) ?? { x: e.x, z: e.z, yaw: e.yaw };
    this.enemyView.update(dt, { x: es.x, z: es.z, yaw: es.yaw, ai: e.ai }, t);
    // junker hide doors mirror who's tucked in (the leaf opens to let them
    // in, latches behind them, and opens again on the way out — world3d)
    for (const s of this.map.hideSpots) {
      let occupied = false;
      for (const p of st.players.values()) {
        if (p.hidden && Math.hypot(p.x - s.x, p.z - s.z) < 1) occupied = true;
      }
      this.world3d.setHideOccupied(s.id, occupied);
    }
    // gate (open for the drive-in, then shut behind the crew until quota)
    this.world3d.setGateOpen(st.gateOpen || st.phase === "arrive");
    // doors
    for (const dv of this.world3d.doorViews) {
      const ds = st.doors.get(dv.def.id);
      if (ds && ds.open !== dv.open) {
        this.world3d.setDoor(this.world3d.doorViews.indexOf(dv), ds.open);
      }
    }
  }

  /** Per-sid footstep cadence state for updateRemoteAudio. */
  private remoteStride = new Map<string, { lx: number; lz: number; acc: number }>();

  /**
   * Teammate positional audio, mirroring the Caretaker's estep block: the
   * cadence accumulates RENDERED distance (post-interpolation), so the 20 Hz
   * patch cadence still yields a steady beat, and each cue lands where the
   * eye already sees the avatar — sound and sight can never disagree because
   * both read the same snapshot buffer.
   */
  private updateRemoteAudio(sid: string, p: PlayerState, rx: number, rz: number, cam: { x: number; z: number; yaw: number }): void {
    let stride = this.remoteStride.get(sid);
    if (!stride) {
      stride = { lx: rx, lz: rz, acc: 0 };
      this.remoteStride.set(sid, stride);
    }
    const moved = Math.hypot(rx - stride.lx, rz - stride.lz);
    stride.lx = rx;
    stride.lz = rz;
    // legs only: van riders / downed / dead / hidden teammates make no steps,
    // and a snap frame (render cut past the 2.5 m teleport guard) must not
    // bank phantom travel into the accumulator
    if (p.seat > 0 || p.downed || p.dead || p.hidden || moved >= 1.5) {
      stride.acc = 0;
      return;
    }
    stride.acc += moved;
    const rolling = p.gear > 0 && !p.carrying && !p.carryBody;
    if (stride.acc >= (rolling ? 1.25 : REMOTE_STRIDE)) {
      stride.acc = 0;
      if (rolling) audio.wheelRoll(p.gear, isIndoorSurface(this.map, rx, rz), { x: rx, z: rz, cam });
      else audio.playEventAt("pstep", rx, rz, cam, p.sprinting);
    }
  }

  private updateEnemyAudio(st: RoomState, dt: number): void {
    const e = st.enemy;
    const me = st.players.get(this.net.sid);
    if (!me) return;
    const d = dist2d(this.predictor.body.x, this.predictor.body.z, e.x, e.z);
    const chasing = e.ai === 2 || e.ai === 3;
    // Caretaker sounds, positioned through playEventAt
    const cam = { x: this.camera.position.x, z: this.camera.position.z, yaw: this.input.yaw };
    const ex = this.enemyView.group.position.x; // interpolated render position
    const ez = this.enemyView.group.position.z;
    if (this.spottedCd > 0) this.spottedCd -= dt;
    if (this.youSpottedCd > 0) this.youSpottedCd -= dt;
    if (this.lostCd > 0) this.lostCd -= dt;
    if (st.phase === "scavenge" || st.phase === "escape") {
      // State-vocabulary transition cues, split by victim now that chaseSid is
      // on the wire: locked onto ME = full-volume sting + toast (it is coming
      // for me specifically); locked onto someone else = the softer positional
      // cue as before. The targeted-you sting keeps its own short cooldown so
      // forced-door chase pauses do not machine-gun the toast, while a genuine
      // lose-then-re-find (>= LOSE_SIGHT_GRACE apart) still re-warns.
      if (e.ai === 2 && this.lastEnemyAi !== 2) {
        if (e.chaseSid === this.net.sid && this.youSpottedCd <= 0) {
          this.youSpottedCd = 3;
          audio.sting();
          this.store.toast("IT'S SEEN YOU. RUN.", "warn");
          this.caption("(shrill sting — IT HAS SEEN YOU)");
        } else if (e.chaseSid !== this.net.sid && this.spottedCd <= 0) {
          this.spottedCd = 6;
          audio.playEventAt("spotted", ex, ez, cam);
        }
      }
      // Lost the trail: the exhale lands differently on its ex-target —
      // floored attenuation ("lostYou") reads as personal without ever
      // approaching the sting's volume. The strike path (2/3 -> recover)
      // stays cue-less on purpose: the windup/strike cues already dominate it.
      if ((this.lastEnemyAi === 2 || this.lastEnemyAi === 3) && (e.ai === 0 || e.ai === 1) && this.lostCd <= 0) {
        this.lostCd = 8;
        if (this.lastEnemyChaseSid === this.net.sid) {
          audio.playEventAt("lostYou", ex, ez, cam);
        } else {
          audio.playEventAt("lost", ex, ez, cam);
        }
      }
      if (e.ai === 3 && this.lastEnemyAi !== 3) {
        audio.playEventAt("windup", ex, ez, cam);
      }
      // investigating: faint dry cloth ticks so searching has its own texture
      if (e.ai === 1) {
        this.itickTimer -= dt;
        if (this.itickTimer <= 0) {
          this.itickTimer = 1.5 + Math.random() * 0.5;
          audio.playEventAt("itick", ex, ez, cam);
        }
      } else {
        this.itickTimer = 1.8; // stop instantly on any state change
      }
    }
    this.lastEnemyAi = e.ai;
    this.lastEnemyChaseSid = e.chaseSid;
    const intensity = chasing ? clamp01(1.4 - d / 22) : e.ai === 1 ? clamp01(0.6 - d / 30) : 0;
    audio.setChaseIntensity(intensity);
    audio.heartbeat(dt, intensity);
    if (me.seat === 1) audio.engine(st.van.speed, st.phase === "escape" || st.phase === "arrive");
    else if (me.seat === SEAT.CART_DRIVER) audio.engine(st.cart.speed * 0.55, st.cart.speed !== 0);
    else audio.engine(0, false);

    // tucked in a junker? everything the Caretaker does arrives muffled
    audio.setHidden(me.hidden);

    const moved = Math.hypot(ex - this.lastEnemyX, ez - this.lastEnemyZ);
    this.lastEnemyX = ex;
    this.lastEnemyZ = ez;
    if (st.phase === "scavenge" || st.phase === "escape") {
      // distance-per-stride cadence: the slower it moves, the heavier the steps
      if (moved < 1.5) this.estepDist += moved; // skip teleport frames
      if (this.estepDist >= 1.9) {
        this.estepDist = 0;
        audio.playEventAt("estep", ex, ez, cam);
      }
      // loose metal on the swinging lantern, only while it is calm
      if (e.ai === 0 || e.ai === 1) {
        this.clinkTimer -= dt;
        if (this.clinkTimer <= 0) {
          this.clinkTimer = 2.5 + Math.random() * 4;
          audio.playEventAt("clink", ex, ez, cam);
        }
      } else {
        this.clinkTimer = 3 + Math.random() * 3;
      }
    }
  }

  private updateCamera(dt: number, t: number, st: RoomState | null, nowMs: number): void {
    if (this.frozenCam) {
      const f = this.frozenCam;
      this.camera.position.set(f.x, f.y, f.z);
      this.camera.lookAt(f.tx, f.ty, f.tz);
      return;
    }
    const attract = this.attractMode && !st;
    const me = st?.players.get(this.net.sid);
    // Sprint FOV kick: ease toward a slightly wider view while sprinting, ease
    // back to base otherwise. Sits after the frozenCam return (photo mode is
    // never touched) and ahead of the early-return branches so the FOV always
    // settles even in the menu / spectate paths. The sprint flag is the
    // server's authority (stamina/weight gates already applied there). Attract
    // rests on a narrower cinematic lens; the same ease hands it back on join,
    // which reads as a subtle push-in when the shift starts.
    const sprinting = !!me && me.sprinting && !me.downed && !me.dead && me.seat === 0 && !me.hidden;
    // strike punch: a quick zoom-IN that eases back alongside the hit-stop
    const targetFov = attract
      ? ATTRACT_FOV
      : BASE_FOV + (sprinting ? SPRINT_FOV_KICK : 0) - 7 * this.fovPunch * this.fovPunch;
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * (1 - Math.exp(-FOV_EASE_RATE * dt));
    if (Math.abs(nextFov - this.camera.fov) > 0.001) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }

    if (attract) {
      this.attractCamera(t);
      return;
    }

    if (!st || st.phase === "lobby" || st.phase === "briefing" || st.phase === "results" || !me) {
      // menu orbit over the lot (in-room lobby / briefing / results)
      const r = 26;
      const a = t * 0.08;
      this.camera.position.set(Math.sin(a) * r, 12 + Math.sin(t * 0.2) * 1.5, 10 + Math.cos(a) * r);
      this.camera.lookAt(0, 1, -4);
      return;
    }

    // Input reads live below the attract/lobby returns: at the title no
    // InputManager exists at all (see the input getter).
    let cx = this.predictor.renderX();
    let cz = this.predictor.renderZ();
    let cy: number = PLAYER.EYE;
    let yaw = this.input.yaw;
    let pitch = this.input.pitch;

    if (me.dead) {
      // spectate: follow a living teammate
      const living = [...st.players.entries()].filter(([sid2, p]) => !p.dead && sid2 !== this.net.sid);
      let spectating = "";
      if (living.length) {
        this.spectateIdx %= living.length;
        const [specSid, p] = living[this.spectateIdx]!;
        spectating = p.nick;
        // ride the same interpolated position the avatar renders — raw 20 Hz
        // patches would make the spectate camera itself stutter
        const s = this.remoteBufs.get(specSid)?.sample(nowMs - INTERP_DELAY_MS);
        cx = s ? s.x : p.x;
        cz = s ? s.z : p.z;
        cy = PLAYER.EYE + 1.2;
      } else {
        cy = 18;
      }
      if (spectating !== this.store.state.spectating) this.store.set({ spectating });
      this.camera.position.set(cx, cy, cz);
      this.camera.rotation.set(0, 0, 0);
      this.camera.lookAt(cx + Math.sin(yaw) * 3, cy - 0.5, cz + Math.cos(yaw) * 3);
      return;
    }

    if (me.seat > 0) {
      const cart = SEAT.isCart(me.seat);
      const seat = cart ? CART.SEATS[me.seat - SEAT.CART_DRIVER]! : VAN.SEATS[me.seat - 1]!;
      const v = cart
        ? this.cartBuf.sample(nowMs - this.interpDelayMs) ?? st.cart
        : this.vanBuf.sample(nowMs - this.interpDelayMs) ?? st.van;
      ({ x: cx, z: cz } = vanLocalToWorld(v, seat.x, seat.z));
      cy = cart ? 1.39 : 1.77;
      if (this.cameraSeat !== me.seat) {
        this.input.yaw = v.yaw;
        this.input.pitch = -0.14;
      } else {
        // Keep mouse look relative to the turning vehicle.
        this.input.yaw += Math.atan2(Math.sin(v.yaw - this.vehicleYaw), Math.cos(v.yaw - this.vehicleYaw));
      }
      this.vehicleYaw = v.yaw;
      yaw = this.input.yaw;
      pitch = this.input.pitch;
    } else {
      cy = PLAYER.EYE + this.predictor.body.y;
      if (this.settings.headBob && !me.downed) {
        // bob amplitude tracks the predicted speed so it fades in as you get
        // moving and dies out at rest (the seat/hidden overrides below still
        // win, and bobPhase itself only advances while walking)
        const v = Math.hypot(this.predictor.body.vx, this.predictor.body.vz);
        cy += Math.sin(this.bobPhase) * BOB_AMPLITUDE * clamp01(v / PLAYER.WALK);
      }
      if (me.downed) cy = 0.5;
      if (me.hidden) cy = 1.05; // hunched behind the windshield
    }

    this.cameraSeat = me.seat;
    this.camera.position.set(cx, cy, cz);
    // three.js cameras look along local -Z at yaw 0, but the game's forward
    // convention is (sin yaw, cos yaw) — offset by PI so the camera looks
    // where the character actually moves (W = toward what you see)
    this.camera.rotation.set(pitch, yaw + Math.PI, 0, "YXZ");

    // shake
    if (this.shakeAmount > 0.01 && this.settings.shake) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeAmount * 0.2;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeAmount * 0.2;
      this.camera.rotation.z += (Math.random() - 0.5) * this.shakeAmount * 0.03;
    }
  }

  /** Title cinematic: ease along ATTRACT_PATH. A pure function of wall-clock
   *  t, so stopping/respawning the loop (hidden tab, cancelled join) never
   *  makes the camera pop. */
  private attractCamera(t: number): void {
    let u = ((t % ATTRACT_LOOP_LEN) + ATTRACT_LOOP_LEN) % ATTRACT_LOOP_LEN;
    let i = 0;
    while (u >= ATTRACT_PATH[i]!.dur) {
      u -= ATTRACT_PATH[i]!.dur;
      i = (i + 1) % ATTRACT_PATH.length;
    }
    const a = ATTRACT_PATH[i]!;
    const b = ATTRACT_PATH[(i + 1) % ATTRACT_PATH.length]!;
    const s = u / a.dur;
    const e = s * s * (3 - 2 * s); // smoothstep: rests at every landmark
    const mix = (p: readonly [number, number, number], q: readonly [number, number, number], k: 0 | 1 | 2) =>
      p[k] + (q[k] - p[k]) * e;
    this.camera.position.set(mix(a.pos, b.pos, 0), mix(a.pos, b.pos, 1), mix(a.pos, b.pos, 2));
    const tx = mix(a.look, b.look, 0);
    const tz = mix(a.look, b.look, 2);
    // The desktop sign-in panel sits left of frame. Keep the motel and van
    // visible to its right without changing the first-person projection.
    const offset = this.camera.aspect > 1.2 ? 0.27 : 0;
    this.camera.lookAt(
      tx + (tz - this.camera.position.z) * offset,
      mix(a.look, b.look, 1),
      tz - (tx - this.camera.position.x) * offset,
    );
  }

  private updateMarkers(dt: number): void {
    const now = performance.now();
    for (let i = this.markers3d.length - 1; i >= 0; i--) {
      const m = this.markers3d[i]!;
      if (now > m.until) {
        this.scene.remove(m.mesh);
        this.markers3d.splice(i, 1);
      } else {
        const ring = m.mesh.children[1] as THREE.Mesh;
        const s = 1 + 0.3 * Math.sin(now / 120);
        ring.scale.setScalar(s);
      }
    }
    for (const [sid, b] of this.bubbleSprites) {
      if (now > b.until) {
        b.sprite.parent?.remove(b.sprite);
        this.bubbleSprites.delete(sid);
      }
    }
    void dt;
  }

  cycleSpectate(): void {
    this.spectateIdx++;
  }

  /** Drive-in course dressing: unlit posts/flags so the gates glow at night.
   *  Color state per gate: threaded = dim green, the active gate = pulsing
   *  amber, upcoming = faint blue. Park ring lights up once stage 3 clears. */
  private updateCourseGates(st: RoomState, t: number): void {
    const on = st.phase === "arrive";
    this.courseGates.visible = on;
    if (!on) return;
    const stages = this.map.course.STAGES;
    for (let i = 0; i < stages.length; i++) {
      const gate = this.courseGates.children[i] as THREE.Group;
      const state = i < st.course.stage ? "done" : i === st.course.stage ? "next" : "todo";
      const pulse = state === "next" ? 0.65 + 0.35 * Math.sin(t * 6) : 1;
      for (const child of gate.children) {
        const mat = (child as THREE.Mesh).material as THREE.MeshBasicMaterial;
        if (state === "done") {
          mat.color.setHex(0x9dff8f);
          mat.opacity = 0.26;
        } else if (state === "next") {
          mat.color.setHex(0xffb347);
          mat.opacity = 0.95 * pulse;
        } else {
          mat.color.setHex(0x7fd4ff);
          mat.opacity = 0.3;
        }
      }
    }
    const park = this.courseGates.children[stages.length] as THREE.Mesh;
    const pm = park.material as THREE.MeshBasicMaterial;
    pm.opacity = st.course.stage >= 3 ? 0.55 + 0.4 * Math.sin(t * 5) : 0.18;
  }

  /** HUD key hints mirror the actual input binding for each action. */
  private promptFor(t: TargetInfo | null): string {
    if (!t) return "";
    if (t.kind === "itemHands") return `[LMB] ${t.label}`;
    if (t.kind === "revive" || t.kind === "install") return `[HOLD E] ${t.label}`;
    return `[E] ${t.label}`;
  }

  private pushHud(st: RoomState): void {
    const me = st.players.get(this.net.sid);
    if (!me) return;
    const carried = me.carrying ? st.items.get(me.carrying) : undefined;
    const def = carried ? ITEM_DEFS[carried.defId] : undefined;
    const slots = [...me.slots].map((id) => {
      if (!id) return { id: "", name: "", value: 0 };
      const it = st.items.get(id);
      const d = it ? ITEM_DEFS[it.defId] : undefined;
      return { id, name: d?.name ?? "?", value: it?.value ?? 0 };
    });
    const timer = Math.max(0, st.endsAt - st.now);
    const teammates = [...st.players.entries()]
      .filter(([sid2]) => sid2 !== this.net.sid)
      .map(([sid2, p]) => ({
        sid: sid2,
        nick: p.nick,
        color: p.color,
        hp: p.hp,
        downed: p.downed,
        dead: p.dead,
        bodyVan: p.bodyVan,
        seat: p.seat,
        connected: p.connected,
        dist: Math.round(dist2d(me.x, me.z, p.x, p.z)),
      }));
    const exitDriverNick = st.course.driver ? st.players.get(st.course.driver)?.nick ?? "" : "";
    const exitBlock = st.phase === "escape" && st.course.driver ? this.exitBlockOf(st) : "";
    this.store.set({
      phase: st.phase,
      outcome: st.outcome,
      resultsJson: st.resultsJson,
      timer,
      quota: st.quota,
      salvage: st.salvage,
      hp: me.hp,
      stamina: me.stamina,
      downed: me.downed,
      dead: me.dead,
      bleedLeft: me.bleedAt ? Math.max(0, me.bleedAt - st.now) : 0,
      carrying: me.carrying,
      carryingName: def?.name ?? "",
      carryingWeight: def?.weight ?? 0,
      twoHandle: def?.twoHandle ?? false,
      slots,
      slotSel: me.slotSel,
      caffeinated: me.caffeinated,
      budget: me.budget,
      hasFlashlight: me.hasFlashlight,
      prompt: this.promptFor(this.target),
      teammates,
      ping: this.net.rttMs,
      modifiers: [...st.modifiers],
      escalation: st.escalation,
      gateOpen: st.gateOpen,
      partInstalled: st.van.partInstalled,
      vanDoorsOpen: st.van.doorsOpen,
      strapped: st.van.strapped,
      enemyAi: st.enemy.ai,
      enemyDist: Math.round(dist2d(me.x, me.z, st.enemy.x, st.enemy.z)),
      seat: me.seat,
      driving: me.seat === 1 || me.seat === SEAT.CART_DRIVER,
      vanSpeed: Math.abs(st.van.speed),
      cartSpeed: Math.abs(st.cart.speed),
      cartTaken: !!st.cart.driver || [...st.players.values()].some((p) => p.seat === SEAT.CART_PASSENGER),
      // during the drive-in the shift clock has not started — show it full
      // (a solo run's later rounds run a shorter clock)
      ...(st.phase === "arrive" ? { timer: st.solo ? soloSeconds([...st.modifiers], st.round) : missionSeconds([...st.modifiers]) } : {}),
      mapId: st.mapId || this.map.id,
      mapName: mapById(st.mapId).name,
      nextMapId: st.nextMapId,
      nextMapName: mapById(st.nextMapId).name,
      solo: st.solo,
      round: st.round,
      roundsCleared: st.roundsCleared,
      banked: st.banked,
      courseStage: st.course.stage,
      courseAuto: st.course.autopilot,
      exitDriver: st.course.driver,
      exitDriverNick,
      exitBlock,
      carryBodyNick: me.carryBody ? st.players.get(me.carryBody)?.nick ?? "" : "",
      locked: this.input.locked,
      lockDenied: this.input.lockDenied,
      fps: this.fpsN > 0 ? Math.round(this.fpsN / Math.max(0.001, this.fpsAcc)) : 0,
      leaveWarn: this.store.state.leaveWarn,
    });
    if (this.fpsN > 5) {
      this.fpsAcc = 0;
      this.fpsN = 0;
    }
    // phase change side effects
    if (st.phase !== this.lastPhase) {
      if (st.phase === "arrive") this.store.toast("Drive us in — thread the three gates, then park at the ring.", "info");
      if (st.phase === "scavenge") this.store.toast("Shift started. Find valuables, find the distributor, don't die.", "info");
      if (st.phase === "escape") this.store.toast("Everyone in the van! DRIVE.", "good");
      this.lastPhase = st.phase;
    }
    // STORM CELL: atmosphere exists only mid-mission — rain and lightning are
    // silent in the lobby and die at results. Modifiers only change at mission
    // start, so the phase gate is enough; read fresh every push anyway so a
    // reconnect into a running storm wires up too.
    const stormOn = (st.phase === "scavenge" || st.phase === "escape") && [...st.modifiers].includes("storm");
    if (stormOn !== this.stormOn) {
      this.stormOn = stormOn;
      this.world3d.setStorm(stormOn);
      audio.setRain(stormOn);
      this.world3d.onFlash = stormOn ? () => audio.thunder() : null;
    }
    if (me.seat !== this.wasSeated) {
      this.wasSeated = me.seat;
      audio.engineLoop();
    }
    if (this.store.state.leaveWarn > 0 && st.phase !== "escape") {
      this.store.set({ leaveWarn: 0 });
    }
  }

  /** Client mirror of the server's exitDriverBlock() for the HUD banner. */
  private exitBlockOf(st: RoomState): string {
    const d = st.players.get(st.course.driver);
    if (!d || !d.connected) return "";
    if (d.dead) return d.bodyVan ? "" : "body";
    if (d.downed) return "down";
    return "";
  }
}

