// Builds the static 3D world from the shared site data (packages/shared map.ts
// + map-*.ts). Everything is procedural low-poly geometry; surfaces use the
// seeded procedural texture set from textures.ts (see docs/ART.md for the
// palette and manifest). Lighting rule: warm = safety, cold = building interior,
// red = hazard.
//
// One instance renders ONE site. The geometry, floors, roofs, lights, plates
// and clutter come from the site's data; the hand-placed furniture lives in the
// per-site dressing builders at the bottom of this file. Engine.swapSite()
// rebuilds the instance when a room opens on another site.
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import drainSource from "../../../../art/sculta/storm-drain.obj?raw";
import ventSource from "../../../../art/sculta/vent.obj?raw";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  mapById, doorAabb, mulberry32, WALL_T,
  type DoorDef, type PropDef, type MapDef, type Theme, type HideSpot,
} from "@last-stop/shared";
import { buildTextures, PAL, type Tex } from "./textures.js";

export interface DoorView {
  def: DoorDef;
  group: THREE.Group;
  open: boolean;
}

interface ManagedLight {
  light: THREE.PointLight;
  range: number;
  essential?: boolean; // never culled, survives blackout
}

interface Flicker {
  light: THREE.PointLight;
  mat: THREE.MeshBasicMaterial | null;
  base: number;
  style: 0 | 1 | 2 | 3; // steady | buzz | failing | pulse
  seed: number;
  /** original style, kept so a Low -> higher tier switch can restore it */
  style0?: 0 | 1 | 2 | 3;
  color?: THREE.Color;
}

/** one merged draw call produced by bakeStatic() */
interface BakeBucket {
  geos: THREE.BufferGeometry[];
  meshes: THREE.Mesh[];
  mat: THREE.Material;
}

// STORM CELL: distant lightning. The flash is a cold sky-wide hemisphere
// spike, additive to the existing night grade; spikes are counted in frames,
// not timed, so a flash is literally 2-4 rendered frames of jittered light.
const STORM_FLASH_PEAK = 2.2;
const STORM_FLASH_GAP_MIN = 8; // seconds between flashes
const STORM_FLASH_GAP_MAX = 25;

/** how many non-essential point lights may be on at once (see cullLights);
 *  the Low tier keeps fewer so weak GPUs light fewer pixels per frame */
const LIGHT_BUDGET_FULL = 14;
const LIGHT_BUDGET_LOW = 8;

// junker door / lid timing: the leaf stands open while you climb in, then
// latches shut behind you; it opens again to let you out and closes after.
const HIDE_OPEN_S = 0.9;
const HIDE_EXIT_S = 1.1;

type HideMode = "closed" | "enter" | "settle" | "exit";

interface HideDoor {
  group: THREE.Group;
  kind: HideSpot["kind"];
  baseYaw: number;
  dome: THREE.PointLight | null;
  /** someone is tucked in this spot right now (replicated player state) */
  occupied: boolean;
  mode: HideMode;
  t: number;
}

export class World3D {
  group = new THREE.Group();
  doorViews: DoorView[] = [];
  gateGroup = new THREE.Group();
  lamps: { light: THREE.PointLight; head: THREE.Mesh }[] = [];
  signGroup: THREE.Group | null = null;
  /** the site this instance renders */
  map: MapDef;

  private tex: Tex;
  /** shared texture kit (the van borrows vanPaint + decals from it) */
  get textureKit(): Tex {
    return this.tex;
  }
  private kit = new Set<THREE.Texture>();
  private managed: ManagedLight[] = [];
  private flickers: Flicker[] = [];
  private fan: THREE.Group | null = null;
  private dust: THREE.Points[] = [];
  private blackout = false;
  private poweredPools: THREE.Mesh[] = [];
  private signMaterial: THREE.MeshBasicMaterial | null = null;
  private lowQuality = false;
  private lightBudget = LIGHT_BUDGET_FULL;
  // storm atmosphere (STORM CELL modifier)
  private stormLight: THREE.HemisphereLight | null = null;
  private stormOn = false;
  private stormFlashAt = 0; // update-clock seconds; < 0 = needs scheduling
  private stormFramesLeft = 0;
  /** Wired by the engine to the thunder cue; fired when a flash begins. */
  onFlash: (() => void) | null = null;
  /** accessibility: reduceFlash softens the lightning spikes to a steady,
   *  dim glow — the storm stays audible and visible without the strobe. */
  private reduceFlash = false;
  private disposables: { geo?: THREE.BufferGeometry; mat?: THREE.Material; tex?: THREE.Texture }[] = [];
  /** static scenery tagged during the build; bakeStatic() merges it per material family */
  private staticParts: THREE.Mesh[] = [];
  private hideDoors = new Map<string, HideDoor>();

  constructor(mapId?: string) {
    this.map = mapById(mapId);
    this.tex = buildTextures();
    for (const t of Object.values(this.tex)) if (t instanceof THREE.Texture) this.kit.add(t);
    this.build();
  }

  /** Swap the whole lot to another site. The texture kit survives (the van
   *  and cart borrow from it); the caller re-adds `this.group` to its scene. */
  load(mapId: string): boolean {
    const next = mapById(mapId);
    if (next === this.map) return false;
    this.dispose();
    this.map = next;
    this.group = new THREE.Group();
    this.doorViews = [];
    this.lamps = [];
    this.gateGroup = new THREE.Group();
    this.signGroup = null;
    this.managed = [];
    this.flickers = [];
    this.fan = null;
    this.dust = [];
    this.poweredPools = [];
    this.signMaterial = null;
    this.staticParts = [];
    this.hideDoors.clear();
    this.disposables = [];
    this.build();
    return true;
  }

  private build(): void {
    this.buildGround();
    this.buildIronwork();
    this.buildWalls();
    this.buildRoomsAndRoofs();
    this.buildDoors();
    this.buildGate();
    this.buildProps();
    this.buildHideSpotDoors();
    this.buildLamps();
    this.buildInteriorLights();
    this.buildRoomDressing();
    this.buildSign();
    this.buildAtmosphere();
    this.buildSky();
    this.buildStorm();
    // fold every tagged static mesh into one draw call per material family
    this.bakeStatic();
    for (const flicker of this.flickers) flicker.color = flicker.mat?.color.clone();
    this.setQuality(this.lowQuality ? "low" : "high");
  }

  // ------------------------------------------------------------------ helpers
  private mat(map: THREE.Texture, color = 0xffffff, flat = false): THREE.MeshLambertMaterial {
    const m = new THREE.MeshLambertMaterial({ map, color, flatShading: flat });
    this.disposables.push({ mat: m, tex: map });
    return m;
  }

  private solid(color: number | string, flat = false): THREE.MeshLambertMaterial {
    const m = new THREE.MeshLambertMaterial({ color, flatShading: flat });
    this.disposables.push({ mat: m });
    return m;
  }

  private basic(color: number | string): THREE.MeshBasicMaterial {
    const m = new THREE.MeshBasicMaterial({ color });
    this.disposables.push({ mat: m });
    return m;
  }

  /** unlit, semi-emissive glass (dark window panes, dead TV screens) */
  private glassDark(color = 0x0e151d): THREE.MeshBasicMaterial {
    return this.basic(color);
  }

  private box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    this.disposables.push({ geo: m.geometry });
    return m;
  }

  /** this.box for never-animated scenery: tagged so bakeStatic() can merge it */
  private sbox(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
    const m = this.box(w, h, d, mat, x, y, z);
    this.staticParts.push(m);
    return m;
  }

  /** custom-geometry static mesh (cylinders, tires, cones...) tagged for the merge */
  private smesh<T extends THREE.Mesh>(m: T): T {
    this.staticParts.push(m);
    return m;
  }

  /** static cylinder standing on its base at (x, y, z) */
  private scyl(r: number, h: number, mat: THREE.Material, x: number, y: number, z: number, seg = 10): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat);
    m.position.set(x, y, z);
    this.disposables.push({ geo: m.geometry });
    return this.smesh(m);
  }

  // -------------------------------------------------------------- static bake
  /**
   * Draw-call pass: the software-renderer target pays per draw call, so all
   * tagged static scenery is folded into one BufferGeometry per material
   * family. Two tricks keep the buckets coarse:
   *  - repeat: rep() clones share .source with their base canvas, and a
   *    material repeat is just a UV multiply — so it is baked into each
   *    geometry's UVs and the merged mesh uses the base texture at repeat
   *    (1,1). This is what lets every plaster wall / room floor merge despite
   *    their per-wall / per-room repeat clones.
   *  - tint: material.color is baked into a vertex-color attribute and the
   *    merged material is white + vertexColors, so every tint of one texture
   *    (all the metalWorn props, the wood furniture) and every solid color
   *    shares a single draw call. Color math is unchanged (white * vColor *
   *    map == original color * map).
   * Deliberately NOT merged: door/hide-door/gate/fan/sign groups (animated),
   * interior-light casings and flicker-driven bulbs/tubes (their materials are
   * recolored every frame), transparent decals/pools/car glass (blend order),
   * and dust/stars (Points). Merged geometry spans the whole lot, so the
   * per-mesh frustum culling the originals had is gone — accepted trade: the
   * merged vertex counts are tiny while SwiftShader's per-draw overhead is not.
   */
  private bakeStatic(): void {
    // materials the flicker loop recolors must stay on their own live meshes
    const live = new Set<THREE.Material>();
    for (const f of this.flickers) if (f.mat) live.add(f.mat);
    // rep() clones share .source with the base texture; map source -> base (repeat 1,1)
    const baseOf = new Map<string, THREE.Texture>();
    const kit: THREE.Texture[] = [
      this.tex.asphalt, this.tex.gravel, this.tex.plaster, this.tex.garageSteel,
      this.tex.concrete, this.tex.vinyl, this.tex.carpet, this.tex.wood,
      this.tex.corrugated, this.tex.metalWorn, this.tex.vanPaint,
      this.tex.junkerTeal, this.tex.primerCar, this.tex.upholstery,
    ];
    for (const t of kit) baseOf.set(t.source.uuid, t);
    const buckets = new Map<string, BakeBucket>();
    for (const mesh of this.staticParts) {
      const src = mesh.material as THREE.MeshLambertMaterial | THREE.MeshBasicMaterial;
      const lambert = src instanceof THREE.MeshLambertMaterial;
      const basic = src instanceof THREE.MeshBasicMaterial;
      // skip anything animated (flicker recolor) or blended (draw-order sensitive)
      if ((!lambert && !basic) || live.has(src) || src.transparent) continue;
      const flat = lambert ? src.flatShading : false;
      const map = src.map;
      const key = `${lambert ? "L" : "B"}|${flat ? 1 : 0}|${map ? map.source.uuid : "none"}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        const baseMap = map ? baseOf.get(map.source.uuid) ?? map : null;
        const damp = baseMap === this.tex.asphalt || baseMap === this.tex.concrete;
        const metal = baseMap === this.tex.metalWorn || baseMap === this.tex.corrugated || baseMap === this.tex.garageSteel;
        const mat = lambert && (damp || metal)
          ? new THREE.MeshStandardMaterial({
              vertexColors: true, map: baseMap, bumpMap: baseMap,
              bumpScale: damp ? 0.038 : 0.018, metalness: metal ? 0.38 : 0.04,
              roughness: baseMap === this.tex.asphalt ? 0.51 : 0.72,
            })
          : lambert
          ? new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: flat, map: baseMap })
          : new THREE.MeshBasicMaterial({ vertexColors: true, map: baseMap });
        this.disposables.push({ mat, tex: baseMap ?? undefined });
        bucket = { geos: [], meshes: [], mat };
        buckets.set(key, bucket);
      }
      const geo = mesh.geometry.clone();
      mesh.updateMatrix(); // tagged meshes are direct group children: local TRS is everything
      geo.applyMatrix4(mesh.matrix);
      // bake the material's texture repeat into the UVs (see doc comment)
      if (map) {
        const uv = geo.getAttribute("uv");
        const rx = map.repeat.x;
        const ry = map.repeat.y;
        if (uv && (rx !== 1 || ry !== 1)) {
          for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
        }
      }
      // bake tint into vertex colors; src.color is already linear working space
      const n = geo.getAttribute("position").count;
      const colors = new Float32Array(n * 3);
      // Keep interior contrast on tiers without moon shadow maps.
      const px = mesh.position.x;
      const pz = mesh.position.z;
      const indoor = this.map.rooms.some((r) => px > r.x0 - 0.2 && px < r.x1 + 0.2 && pz > r.z0 - 0.2 && pz < r.z1 + 0.2);
      const grade = indoor ? 0.5 : 1;
      for (let i = 0; i < n; i++) {
        colors[i * 3] = src.color.r * grade;
        colors[i * 3 + 1] = src.color.g * grade;
        colors[i * 3 + 2] = src.color.b * grade;
      }
      geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      bucket.geos.push(geo);
      bucket.meshes.push(mesh);
    }
    for (const [key, bucket] of buckets) {
      const merged = mergeGeometries(bucket.geos, false);
      if (!merged) continue; // attribute mismatch would be a bug; keep originals
      const baked = new THREE.Mesh(merged, bucket.mat);
      baked.castShadow = baked.receiveShadow = key.startsWith("L|");
      baked.name = `baked.${key}.${bucket.meshes.length}`;
      this.group.add(baked);
      this.disposables.push({ geo: merged });
      // originals leave the graph; their geometries/materials stay in
      // disposables and are freed exactly once by dispose() (they were never
      // rendered, so no GPU resources were ever allocated for them)
      for (const m of bucket.meshes) this.group.remove(m);
    }
  }

  private pointLight(color: number, intensity: number, range: number, x: number, y: number, z: number, essential = false): THREE.PointLight {
    const l = new THREE.PointLight(color, intensity, range, 1.8);
    l.position.set(x, y, z);
    this.group.add(l);
    this.managed.push({ light: l, range, essential });
    return l;
  }

  private decalPlane(tex: THREE.Texture, w: number, h: number, x: number, y: number, z: number, rotY = 0): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    this.group.add(m);
    this.disposables.push({ geo: m.geometry, mat, tex });
    return m;
  }

  /** Unlit text panel whose canvas matches the plane's aspect ratio, so the
   *  letters keep their proportions at any size (decal() is always square). */
  private textPanel(
    lines: { text: string; color: string; fy: number; fh: number }[],
    w: number, h: number, x: number, y: number, z: number,
    rotY = 0, bg = "", opacity = 1,
  ): THREE.Mesh {
    const cw = 512;
    const ch = Math.max(32, Math.round((cw * h) / w));
    const c = document.createElement("canvas");
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext("2d")!;
    if (bg) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cw, ch);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const l of lines) {
      ctx.font = `bold ${Math.round(ch * l.fh)}px monospace`;
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, cw / 2, ch * l.fy);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const m = this.decalPlane(tex, w, h, x, y, z, rotY);
    (m.material as THREE.MeshBasicMaterial).opacity = opacity;
    return m;
  }

  private get theme(): Theme {
    return this.map.theme;
  }

  // ------------------------------------------------------------------ ground
  private buildIronwork(): void {
    // Sculta exports Z-up. Keep the vent upright and turn the drain face skyward.
    const loader = new OBJLoader();
    const iron = new THREE.MeshStandardMaterial({
      map: this.tex.metalWorn, bumpMap: this.tex.metalWorn, bumpScale: 0.022,
      color: 0x998675, roughness: 0.65, metalness: 0.48,
    });
    this.disposables.push({ mat: iron });
    const plate = (source: string) => {
      const part = loader.parse(source).children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
      const geo = part.geometry;
      part.material.dispose();
      const pos = geo.getAttribute("position");
      const uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
      for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5);
      geo.setAttribute("uv", uv);
      this.disposables.push({ geo });
      return geo;
    };
    const grate = plate(drainSource);
    const vent = plate(ventSource);
    const backing = this.solid(0x0b0c10);
    const road = this.map.road;
    for (let x = road.x0 + 6; x < road.x1; x += 14) {
      const z = road.z1 - 0.8;
      const drain = new THREE.Mesh(grate, iron);
      drain.rotation.x = -Math.PI / 2;
      drain.position.set(x, 0.013, z);
      drain.receiveShadow = true;
      this.group.add(drain, this.sbox(1.27, 0.013, 0.67, backing, x, 0.012, z));
    }
    for (const p of this.map.props) {
      if (p.kind !== "vending") continue;
      const panel = new THREE.Mesh(vent, iron);
      panel.position.set(p.x, 0.33, p.z + p.d / 2 + 0.03);
      this.group.add(panel, this.sbox(0.69, 0.35, 0.02, backing, p.x, 0.33, panel.position.z - 0.019));
    }
  }

  private buildGround(): void {
    const th = this.theme;
    const road = this.map.road;
    // asphalt lot (6 m per texture tile keeps texel density consistent everywhere)
    const lotMat = this.mat(this.tex.rep(this.tex.asphalt, 70 / 6, 54 / 6));
    this.group.add(this.sbox(70, 0.1, 54, lotMat, 0, -0.05, 0));
    const roadW = road.x1 - road.x0 + 36;
    const roadMat = this.mat(this.tex.rep(this.tex.asphalt, roadW / 6, (road.z1 - road.z0) / 6));
    const roadCz = (road.z0 + road.z1) / 2;
    this.group.add(this.sbox(roadW, 0.1, road.z1 - road.z0 - 0.4, roadMat, road.x0 + (road.x1 - road.x0) / 2 - 18, -0.045, roadCz));
    // center dashes + painted stall lines (paint sits on the asphalt)
    const paint = this.solid(0x8a8064);
    for (let x = road.x0 + 4; x < road.x1 + 4; x += 5) {
      this.group.add(this.sbox(2.2, 0.02, 0.16, paint, x, 0.03, roadCz));
    }
    for (const s of th.stalls) {
      this.group.add(this.sbox(0.14, 0.02, 3.2, paint, s.x - 1.5, 0.03, s.z + 1.9));
      this.group.add(this.sbox(0.14, 0.02, 3.2, paint, s.x + 1.5, 0.03, s.z + 1.9));
    }
    // gravel / dirt yards
    for (const g of th.gravel ?? []) {
      const mat = this.mat(this.tex.rep(this.tex.gravel, Math.max(1, Math.round(g.w / 5)), Math.max(1, Math.round(g.d / 5))));
      this.group.add(this.sbox(g.w, 0.06, g.d, mat, g.x, 0.0, g.z));
    }
    // parking bumpers
    const bump = this.solid(0x3a3d42);
    for (const s of th.stalls) {
      this.group.add(this.sbox(2.4, 0.14, 0.5, bump, s.x, 0.07, s.z));
    }
    // The wet lot reads in motion through specular patches under the lamps.
    // Merge the puddles into one draw call and keep them above the asphalt.
    const puddleMap = this.tex.decal(128, (ctx, size) => {
      const rnd = mulberry32(0x9add1e);
      ctx.save();
      ctx.scale(1, 0.75);
      for (let i = 0; i < 12; i++) {
        const x = 28 + rnd() * 71;
        const y = 51 + rnd() * 63;
        const radius = 14 + rnd() * 15;
        const pool = ctx.createRadialGradient(x, y, radius * 0.66, x, y, radius);
        pool.addColorStop(0, "rgba(52,65,71,0.68)");
        pool.addColorStop(1, "rgba(30,37,42,0)");
        ctx.fillStyle = pool;
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
      ctx.restore();
    });
    const puddleMaterial = new THREE.MeshPhongMaterial({
      map: puddleMap, color: 0xb2bac1, specular: 0x8c9dba, shininess: 32, transparent: true, depthWrite: false,
    });
    const planes = th.puddles.map(({ x, z, w, d, rot }) =>
      new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).rotateY(rot).translate(x, 0.024, z),
    );
    if (planes.length) {
      const puddles = mergeGeometries(planes);
      for (const plane of planes) plane.dispose();
      if (puddles) {
        this.group.add(new THREE.Mesh(puddles, puddleMaterial));
        this.disposables.push({ geo: puddles, mat: puddleMaterial, tex: puddleMap });
      }
    }
    // oil stains under the wrecks
    for (const { x, z, s } of th.oil) {
      const tex = this.tex.decal(256, (ctx, sz) => {
        const rnd = mulberry32(Math.floor(Math.abs(x) * 31 + Math.abs(z) * 7));
        for (let i = 0; i < 5; i++) {
          const g = ctx.createRadialGradient(sz / 2 + (rnd() - 0.5) * sz * 0.3, sz / 2 + (rnd() - 0.5) * sz * 0.3, 4, sz / 2, sz / 2, sz * (0.2 + rnd() * 0.25));
          g.addColorStop(0, "rgba(8,10,10,0.75)");
          g.addColorStop(0.7, "rgba(15,16,14,0.35)");
          g.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, sz, sz);
        }
      });
      this.decalPlane(tex, s, s, x, 0.028, z, 0);
    }
  }

  // ------------------------------------------------------------------ walls
  private buildWalls(): void {
    // tile wall textures every ~4 m so speckle/stain detail survives on long
    // walls (each wall box maps UV 0..1 per face; repeat comes from clones)
    const wallMatCache = new Map<string, THREE.MeshLambertMaterial>();
    const tiledWallMat = (base: THREE.CanvasTexture, alongM: number, tileM: number): THREE.MeshLambertMaterial => {
      const rx = Math.max(1, Math.round(alongM / tileM));
      const key = `${base.uuid}:${rx}`;
      let m = wallMatCache.get(key);
      if (!m) {
        m = this.mat(this.tex.rep(base, rx, 1));
        wallMatCache.set(key, m);
      }
      return m;
    };
    const garageMat = this.mat(this.tex.garageSteel);
    const fenceMat = this.solid(0x2a2c31);
    const railMat = this.mat(this.tex.wood, 0x9a8a76);
    for (const w of this.map.wallBoxes) {
      const { x0, z0, x1, z1 } = w.aabb;
      const width = x1 - x0;
      const depth = z1 - z0;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      const along = Math.max(width, depth);
      const isGarage = w.kind === "wall" && w.h > 3.5;
      const isScreen = w.kind === "screen";
      const mat =
        w.kind === "wall"
          ? isGarage
            ? along > 6
              ? tiledWallMat(this.tex.garageSteel, along, 3)
              : garageMat
            : tiledWallMat(this.tex.plaster, along, 4)
          : isScreen
            ? this.mat(this.tex.concrete, 0xd6dad2)
            : w.kind === "rail"
              ? railMat
              : fenceMat;
      this.group.add(this.sbox(width, w.h, depth, mat, cx, w.h / 2, cz));
      if (w.kind === "fence") {
        // chain-link read: rails top and bottom + posts every 4 m
        const post = this.solid(0x232529);
        const alongFence = width > depth;
        const len = alongFence ? width : depth;
        const rail = this.solid(0x3a3d44);
        for (const ry of [w.h - 0.06, 0.12]) {
          if (alongFence) this.group.add(this.sbox(len, 0.07, 0.07, rail, cx, ry, cz));
          else this.group.add(this.sbox(0.07, 0.07, len, rail, cx, ry, cz));
        }
        for (let d = 0; d <= len; d += 4) {
          const px = alongFence ? x0 + d : cx;
          const pz = alongFence ? cz : z0 + d;
          this.group.add(this.sbox(0.14, w.h + 0.15, 0.14, post, px, (w.h + 0.15) / 2, pz));
        }
      } else if (isScreen) {
        this.buildScreenTower(cx, cz, width, w.h);
      }
    }
  }

  /** The drive-in's screen slab: painted face, a faded title, steel legs and
   *  back-braces so it reads as a built thing from the field. */
  private buildScreenTower(cx: number, cz: number, width: number, h: number): void {
    const faceZ = cz + WALL_T / 2 + 0.01;
    const steel = this.solid(0x3a3f45);
    const leg = Math.max(3, Math.round(width / 4));
    for (let i = 0; i <= leg; i++) {
      const x = cx - width / 2 + (width / leg) * i;
      this.group.add(this.sbox(0.3, h + 0.3, 0.3, steel, x, (h + 0.3) / 2, cz - 0.5));
      // diagonal brace back to the ground (a tilted box: the bake keeps rotation)
      const brace = this.box(0.2, 5.4, 0.2, steel, x, (h * 0.62) / 2, cz - 0.5 - 1.25);
      brace.rotation.x = -0.42;
      this.smesh(brace);
    }
    this.group.add(this.sbox(width + 0.2, 0.25, 0.5, steel, cx, h + 0.12, cz));
    // Faded framing lines and the original screen's star crest are baked with the facade.
    const border = this.solid(0x6c756f);
    for (const y of [h * 0.24, h * 0.82]) {
      this.smesh(this.box(width * 0.86, 0.055, 0.04, border, cx, y, faceZ));
    }
    this.textPanel([{ text: "✦", color: "#c6a263", fy: 0.50, fh: 0.75 }],
      1.8, 1, cx, h * 0.85, faceZ + 0.03, 0, "", 0.75);
    // the title is still up there, faded
    this.textPanel(
      [
        { text: "STARLITE", color: "#d8d2c0", fy: 0.4, fh: 0.46 },
        { text: "Closed for the season", color: "#b3a688", fy: 0.8, fh: 0.16 },
      ],
      width * 0.72, 3.6, cx, h * 0.56, faceZ, 0, "", 0.55,
    );
  }

  // ------------------------------------------------------------------ rooms
  private buildRoomsAndRoofs(): void {
    this.map.rooms.forEach((room, i) => {
      const w = room.x1 - room.x0;
      const d = room.z1 - room.z0;
      const floor = room.floor ?? (room.id === "GAR"
        ? "garage"
        : ["LAU", "MAI", "BOI", "STO"].includes(room.id)
          ? "concrete"
          : room.id === "COR" ? "vinyl" : i % 2 === 0 ? "carpet" : "vinyl");
      let mat: THREE.MeshLambertMaterial;
      if (floor === "garage") mat = this.mat(this.tex.rep(this.tex.concrete, w / 4, d / 4), 0x8f9294);
      else if (floor === "concrete") mat = this.mat(this.tex.rep(this.tex.concrete, w / 4, d / 4), 0xb8b0a4);
      else if (floor === "vinyl") mat = this.mat(this.tex.rep(this.tex.vinyl, w / 4, d / 4));
      else mat = this.mat(this.tex.rep(this.tex.carpet, w / 4, d / 4), 0xc8c2b4);
      this.group.add(this.sbox(w, 0.06, d, mat, (room.x0 + room.x1) / 2, 0.03, (room.z0 + room.z1) / 2));
    });
    const th = this.theme;
    // walkway floor + awning + posts
    if (th.awning) {
      const a = th.awning;
      this.group.add(this.sbox(a.w - 0.6, 0.08, 3, this.mat(this.tex.rep(this.tex.concrete, 8, 0.8), 0xa8a49a), a.x, 0.04, a.z));
      this.group.add(this.sbox(a.w, 0.22, a.d, this.solid(0x2b2830), a.x, a.y, a.z));
      for (const px of a.posts) {
        this.group.add(this.sbox(0.16, a.y - 0.1, 0.16, this.solid(0x35313a), px, (a.y - 0.1) / 2, a.z - 1.4));
      }
    }
    // roofs
    for (const r of th.roofs) {
      this.group.add(this.sbox(r.w, r.h, r.d, this.mat(this.tex.rep(this.tex.corrugated, r.w / 2, r.d / 2)), r.x, r.y, r.z));
    }
    // windows on the front wall: dark glass + cream frames
    const glass = this.glassDark();
    const frame = this.solid(0x8d8067);
    for (const win of th.windows) {
      const ww = win.w ?? 1.9;
      const wh = win.h ?? 1.35;
      const y = win.y ?? 1.9;
      const off = (WALL_T / 2 + 0.02) * win.face;
      if (win.axis === "x") {
        const z = win.z + off;
        this.group.add(this.sbox(ww, wh, 0.1, frame, win.x, y, z));
        this.group.add(this.sbox(ww - 0.3, wh - 0.25, 0.06, glass, win.x, y, z + 0.02 * win.face));
        this.group.add(this.sbox(0.08, wh - 0.25, 0.04, frame, win.x, y, z + 0.06 * win.face));
        this.group.add(this.sbox(ww - 0.3, 0.07, 0.04, frame, win.x, y, z + 0.06 * win.face));
      } else {
        const x = win.x + off;
        this.group.add(this.sbox(0.1, wh, ww, frame, x, y, win.z));
        this.group.add(this.sbox(0.06, wh - 0.25, ww - 0.3, glass, x + 0.02 * win.face, y, win.z));
        this.group.add(this.sbox(0.04, wh - 0.25, 0.08, frame, x + 0.06 * win.face, y, win.z));
        this.group.add(this.sbox(0.04, 0.07, ww - 0.3, frame, x + 0.06 * win.face, y, win.z));
      }
    }
  }

  // ------------------------------------------------------------------ doors
  private buildDoors(): void {
    const driveIn = this.map.id === "drivein";
    const doorMat = driveIn ? this.mat(this.tex.metalWorn, 0x759392) : this.mat(this.tex.wood);
    const kickPlate = this.mat(this.tex.metalWorn, driveIn ? 0xd7d1b5 : 0xb39973);
    const brass = this.solid(0xb9975a);
    for (const def of this.map.doors) {
      const a = doorAabb(def);
      const width = def.w;
      const g = new THREE.Group();
      const side = def.reverseHinge ? -1 : 1;
      const panel = this.box(width - 0.08, 2.15, 0.09, doorMat, side * (width - 0.08) / 2, 0, 0);
      g.add(panel);
      g.add(this.box(width - 0.16, 0.32, 0.10, kickPlate, side * (width - 0.08) / 2, -0.85, 0));
      g.add(this.box(0.06, 0.06, 0.16, brass, side * (width - 0.24), 0.05, 0));
      if (def.axis === "x") {
        g.position.set(def.reverseHinge ? a.x1 : a.x0, 1.08, def.cz);
        g.rotation.y = 0;
      } else {
        g.position.set(def.cx, 1.08, def.reverseHinge ? a.z1 : a.z0);
        g.rotation.y = -Math.PI / 2;
      }
      this.group.add(g);
      this.doorViews.push({ def, group: g, open: def.startOpen });
      this.setDoor(this.doorViews.length - 1, def.startOpen, true);
    }
    // room numbers + corridor plates (findable doors > identical doors).
    // The type shrinks to fit the plate so long names never run off the edge.
    for (const p of this.theme.plates) {
      const text = p.text;
      const w = p.w ?? 1.15;
      const h = p.h ?? 0.34;
      const tex = p.style === "number"
        ? this.tex.decal(128, (ctx, sz) => {
          ctx.fillStyle = PAL.cream;
          ctx.fillRect(sz * 0.1, sz * 0.25, sz * 0.8, sz * 0.5);
          ctx.fillStyle = "#2a2118";
          ctx.font = `bold ${sz * 0.42}px monospace`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(text, sz / 2, sz / 2 + 2);
        })
        : this.tex.decal(256, (ctx, sz) => {
          ctx.fillStyle = PAL.teal;
          ctx.fillRect(0, sz * 0.3, sz, sz * 0.4);
          ctx.fillStyle = "#d8d2c0";
          ctx.font = `bold ${Math.min(sz * 0.19, (sz * 0.86) / (text.length * 0.62))}px monospace`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(text, sz / 2, sz / 2 + 1);
        });
      this.decalPlane(tex, w, h, p.x, p.y, p.z, p.rotY ?? 0);
    }
  }

  setDoor(idx: number, open: boolean, instant = false): void {
    const dv = this.doorViews[idx]!;
    dv.open = open;
    const target = open ? (dv.def.reverseHinge ? 1.9 : -1.9) : 0;
    const closedYaw = dv.def.axis === "x" ? 0 : -Math.PI / 2;
    if (instant) dv.group.rotation.y = closedYaw + target;
    dv.group.userData.targetRot = closedYaw + target;
  }

  // ------------------------------------------------------------------ gate
  private buildGate(): void {
    const GATE = this.map.gate;
    const mat = this.mat(this.tex.metalWorn, 0xb0a89a);
    const bar = this.box(GATE.z1 - GATE.z0, 0.5, 0.22, mat, 0, 0, 0);
    const bar2 = this.box(GATE.z1 - GATE.z0, 0.5, 0.22, mat, 0, 1.4, 0);
    const top = this.box(GATE.z1 - GATE.z0, 0.3, 0.3, this.mat(this.tex.metalWorn), 0, 3.1, 0);
    for (let z = -(GATE.z1 - GATE.z0) / 2; z <= (GATE.z1 - GATE.z0) / 2; z += 1.4) {
      this.gateGroup.add(this.box(0.12, 3.2, 0.12, this.mat(this.tex.metalWorn, 0x8a8578), 0, 1.6, z));
    }
    this.gateGroup.add(bar, bar2, top);
    this.gateGroup.position.set(GATE.x + 0.4, 0, (GATE.z0 + GATE.z1) / 2);
    this.group.add(this.gateGroup);
    // hazard-red gate lamps — the recognizable EXIT
    const lampMat = this.basic(PAL.red);
    this.group.add(this.sbox(0.3, 0.3, 0.3, lampMat, GATE.x + 0.3, 3.4, GATE.z0 - 0.4));
    this.group.add(this.sbox(0.3, 0.3, 0.3, lampMat, GATE.x + 0.3, 3.4, GATE.z1 + 0.4));
    this.flickers.push({ light: this.pointLight(0xb63d35, 5, 9, GATE.x + 0.6, 3.2, GATE.z0 - 0.2, true), mat: null, base: 5, style: 3, seed: 7 });
    this.pointLight(0xb63d35, 5, 9, GATE.x + 0.6, 3.2, GATE.z1 + 0.2, true);
  }

  // ------------------------------------------------------------------ props
  private buildProps(): void {
    for (const p of this.map.props) {
      switch (p.kind) {
        case "vending": {
          this.group.add(this.sbox(p.w, 1.9, p.d, this.mat(this.tex.metalWorn, 0x8a3030), p.x, 0.95, p.z));
          const face = this.glassDark(0x2a3d55);
          this.group.add(this.sbox(p.w - 0.2, 1.2, 0.05, face, p.x, 1.15, p.z + p.d / 2 + 0.03));
          break;
        }
        case "car":
          // a sedan is a cabin hide spot when a "car" hide spot sits on it,
          // otherwise a trunk junker (the sedan builders below)
          if (this.hideSpotOn(p)?.kind === "car") this.buildFrontYardSedan(p);
          else this.buildSouthFenceSedan(p);
          break;
        case "truck":
          this.buildPickup(p);
          break;
        case "rv":
          this.buildRv(p);
          break;
        case "booth": {
          // ticket booth by the gate: cream clapboard, one lit ticket window
          this.group.add(this.sbox(p.w, 2.3, p.d, this.mat(this.tex.wood, 0xcfc6ae), p.x, 1.15, p.z));
          this.group.add(this.sbox(p.w + 0.3, 0.16, p.d + 0.3, this.mat(this.tex.metalWorn, 0x6a6258), p.x, 2.38, p.z));
          this.group.add(this.sbox(p.w + 0.1, 0.5, p.d + 0.1, this.mat(this.tex.metalWorn, 0x8a4a3a), p.x, 0.25, p.z));
          this.group.add(this.sbox(p.w - 0.3, 0.7, 0.05, this.glassDark(0x9fd8c8), p.x, 1.45, p.z + p.d / 2 + 0.03));
          this.group.add(this.sbox(p.w - 0.2, 0.08, 0.3, this.mat(this.tex.wood), p.x, 1.05, p.z + p.d / 2 + 0.12));
          this.pointLight(0x9fd8c8, 4, 6, p.x, 1.5, p.z + p.d / 2 + 0.5, false);
          break;
        }
        case "tower": {
          // projection tower: four legs, a cabin, a ladder
          const steel = this.solid(0x3a3f45);
          const alu = this.mat(this.tex.corrugated);
          const hw = p.w / 2 - 0.08;
          for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as [number, number][]) {
            this.group.add(this.sbox(0.14, 3.7, 0.14, steel, p.x + sx * hw, 1.85, p.z + sz * p.d / 2 * 0.9));
          }
          for (const y of [1.2, 2.4, 3.5]) {
            this.group.add(this.sbox(p.w, 0.08, 0.08, steel, p.x, y, p.z - p.d / 2 * 0.9));
            this.group.add(this.sbox(p.w, 0.08, 0.08, steel, p.x, y, p.z + p.d / 2 * 0.9));
          }
          this.group.add(this.sbox(p.w + 0.4, 1.25, p.d + 0.4, alu, p.x, 4.35, p.z));
          this.group.add(this.sbox(p.w + 0.5, 0.1, p.d + 0.5, steel, p.x, 5.02, p.z));
          this.group.add(this.sbox(0.6, 0.4, 0.05, this.glassDark(0x1a2a33), p.x, 4.4, p.z + p.d / 2 + 0.23));
          for (let y = 0.4; y < 3.6; y += 0.45) this.group.add(this.sbox(0.5, 0.05, 0.05, steel, p.x, y, p.z + p.d / 2 + 0.06));
          this.group.add(this.sbox(0.16, 0.16, 0.16, this.basic(0xb63d35), p.x, 5.16, p.z));
          break;
        }
        case "dome": {
          // playground climbing dome: wireframe hemisphere (not merged — it is
          // the only wireframe material in the scene)
          const m = new THREE.Mesh(
            new THREE.SphereGeometry(p.w / 2, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2),
            new THREE.MeshLambertMaterial({ color: 0x7d929c, wireframe: true }),
          );
          m.position.set(p.x, 0.05, p.z);
          this.disposables.push({ geo: m.geometry, mat: m.material as THREE.Material });
          this.group.add(m);
          break;
        }
        case "counter":
          this.group.add(this.sbox(p.w, 0.08, p.d, this.mat(this.tex.metalWorn, 0x9aa0a8), p.x, 0.92, p.z));
          this.group.add(this.sbox(p.w - 0.3, 0.88, p.d - 0.2, this.mat(this.tex.metalWorn, 0x6a6258), p.x, 0.44, p.z));
          break;
        case "dumpster": {
          this.group.add(this.sbox(p.w, 1.1, p.d, this.mat(this.tex.metalWorn, 0x3d5a44), p.x, 0.55, p.z));
          // a dumpster that is a hide spot gets its animated lid from
          // buildHideSpotDoors instead of this static top
          const isHide = !!this.hideSpotOn(p);
          if (isHide) {
            // dark muck so looking in under the tipped lid reads as garbage
            this.group.add(this.sbox(p.w - 0.2, 0.04, p.d - 0.2, this.solid(0x1c211c), p.x, 1.08, p.z));
          } else {
            this.group.add(this.sbox(p.w + 0.1, 0.12, p.d + 0.1, this.mat(this.tex.metalWorn, 0x2f4636), p.x, 1.16, p.z));
          }
          break;
        }
        case "boilerTank":
        case "generator": {
          if (p.kind === "boilerTank") {
            this.scyl(1.1, 2.4, this.mat(this.tex.metalWorn, 0xa98a72), p.x, 1.2, p.z);
          } else {
            this.group.add(this.sbox(p.w, 0.9, p.d, this.mat(this.tex.metalWorn, 0x5c6a3d), p.x, 0.45, p.z));
            this.group.add(this.sbox(p.w * 0.9, 0.06, p.d * 0.9, this.mat(this.tex.metalWorn, 0x3a3f45), p.x, 0.93, p.z));
            this.scyl(0.3, 1.0, this.solid(0x2a2c30), p.x + p.w * 0.25, 1.25, p.z, 8).rotation.z = Math.PI / 2;
            this.group.add(this.sbox(0.14, 0.14, 0.14, this.basic(PAL.red), p.x - p.w * 0.3, 1.0, p.z + p.d / 2 + 0.04));
          }
          break;
        }
        case "projector": {
          // the booth's projector: a plinth, two upright reels
          this.group.add(this.sbox(p.w, 0.75, p.d, this.solid(0x2a2c30), p.x, 0.38, p.z));
          const steel = this.mat(this.tex.metalWorn, 0x8a8478);
          for (const dx of [-0.28, 0.28]) {
            const reel = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 14), steel);
            reel.rotation.x = Math.PI / 2;
            reel.position.set(p.x + dx, 1.28, p.z);
            this.disposables.push({ geo: reel.geometry });
            this.group.add(this.smesh(reel));
            this.group.add(this.sbox(0.05, 0.42, 0.05, steel, p.x + dx, 0.98, p.z));
          }
          this.group.add(this.sbox(0.5, 0.3, 0.4, this.mat(this.tex.metalWorn, 0x6a6258), p.x, 0.9, p.z + 0.1));
          break;
        }
        case "workbench":
          this.group.add(this.sbox(p.w, 0.12, p.d, this.mat(this.tex.wood, 0xb0a084), p.x, 0.95, p.z));
          this.group.add(this.sbox(p.w - 0.4, 0.9, p.d - 0.3, this.mat(this.tex.metalWorn, 0x6a6258), p.x, 0.45, p.z));
          break;
        case "shelf":
          for (const hy of [0.5, 1.1, 1.7]) {
            this.group.add(this.sbox(p.w, 0.08, p.d, this.mat(this.tex.metalWorn, 0x7c7468), p.x, hy, p.z));
          }
          const along = p.d > p.w;
          for (const o of [-0.44, 0.44]) {
            if (along) this.group.add(this.sbox(0.08, 1.8, 0.08, this.mat(this.tex.metalWorn), p.x, 0.9, p.z + o * p.d));
            else this.group.add(this.sbox(0.08, 1.8, 0.08, this.mat(this.tex.metalWorn), p.x + o * p.w, 0.9, p.z));
          }
          break;
        case "washer":
          for (const oz of [-0.8, 0, 0.8]) {
            this.group.add(this.sbox(p.w, 0.9, 0.7, this.solid(0x9aa0a8), p.x, 0.45, p.z + oz));
            const door = new THREE.Mesh(new THREE.CircleGeometry(0.24, 12), this.glassDark(0x18242e));
            door.position.set(p.x + p.w / 2 + 0.01, 0.5, p.z + oz);
            door.rotation.y = Math.PI / 2;
            this.disposables.push({ geo: door.geometry });
            this.group.add(this.smesh(door));
          }
          break;
        case "tires":
          for (let i = 0; i < 3; i++) {
            const tire = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.18, 8, 14), this.solid(0x181a1d));
            tire.rotation.x = Math.PI / 2;
            tire.position.set(p.x + (i % 2) * 0.5, 0.2 + Math.floor(i / 2) * 0.42, p.z);
            this.disposables.push({ geo: tire.geometry });
            this.group.add(this.smesh(tire));
          }
          break;
        case "kiosk": {
          // the gas-station shed: cream clapboard, cold fluorescent window
          this.group.add(this.sbox(p.w, 2.5, p.d, this.mat(this.tex.wood, 0xcfc6ae), p.x, 1.25, p.z));
          this.group.add(this.sbox(p.w + 0.2, 0.18, p.d + 0.2, this.mat(this.tex.metalWorn, 0x6a6258), p.x, 2.56, p.z));
          this.group.add(this.sbox(1.5, 0.9, 0.05, this.glassDark(0xbfe8d9), p.x, 1.4, p.z + p.d / 2 + 0.03));
          this.pointLight(0xbfe8d9, 6, 8, p.x, 1.5, p.z + p.d / 2 + 0.5, false);
          break;
        }
        case "pumps": {
          // two pumps on a concrete island under one cold lamp
          this.group.add(this.sbox(p.w + 0.5, 0.16, p.d + 0.3, this.solid(0x777c80), p.x, 0.08, p.z));
          for (const oz of [-0.85, 0.85]) {
            this.group.add(this.sbox(p.w, 1.25, 0.45, this.mat(this.tex.metalWorn, 0xb04a3c), p.x, 0.78, p.z + oz));
            this.group.add(this.sbox(p.w - 0.1, 0.5, 0.05, this.glassDark(0x1e2c33), p.x, 1.0, p.z + oz + 0.25));
          }
          this.pointLight(0x9fd8ff, 5, 9, p.x, 3.4, p.z, false);
          break;
        }
        default:
          break;
      }
    }
    const th = this.theme;
    // knocked-over cones + scattered junk (non-colliding flavour)
    const coneMat = this.solid(0xa55235);
    for (const [cx, cz, rot] of th.cones) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.55, 8), coneMat);
      cone.position.set(cx, 0.28, cz);
      cone.rotation.set(Math.PI / 2.1, rot, 0);
      this.disposables.push({ geo: cone.geometry });
      this.group.add(this.smesh(cone));
    }
    const junk = this.solid(0x2c2a26);
    for (const [jx, jz] of th.junk) {
      this.group.add(this.sbox(0.5, 0.3, 0.4, junk, jx, 0.15, jz));
    }
    // drive-in speaker poles down the stall lines
    const poleMat = this.solid(0x3a3d42);
    const speakerMat = this.mat(this.tex.metalWorn, 0x7c7468);
    for (const s of th.speakers ?? []) {
      this.group.add(this.sbox(0.07, 1.25, 0.07, poleMat, s.x, 0.62, s.z));
      this.group.add(this.sbox(0.26, 0.34, 0.16, speakerMat, s.x, 1.36, s.z));
    }
  }

  /** the hide spot that lives on this prop, if any (by footprint overlap) */
  private hideSpotOn(p: PropDef): HideSpot | undefined {
    return this.map.hideSpots.find((h) => Math.abs(h.x - p.x) <= p.w / 2 + 0.3 && Math.abs(h.z - p.z) <= p.d / 2 + 0.3);
  }

  // ---------------------------------------------------------- junker sedans
  // Both sedan builders give a "car" prop a real three-volume body, tinted
  // glass, bumpers and a furnished interior, because the hide camera sits at
  // eye height inside them. Bodies stay axis-aligned inside the p.w x p.d
  // collider footprint; the offsets assume the 4.4 x 1.9 sedan of the site
  // data and line up with the HIDE_SPOTS door anchors.

  private buildFrontYardSedan(p: PropDef): void {
    // faded teal livery with rust streaks; the driver-door throat is cut into
    // the south flank so the engine's hide door closes over a real opening
    const X = p.x;
    const Z = p.z;
    const paint = this.mat(this.tex.junkerTeal);
    const dark = this.solid(0x1a1d20);
    const trim = this.mat(this.tex.metalWorn, 0xc8c2b6);
    const seat = this.mat(this.tex.upholstery, this.map.id === "drivein" ? 0x98654f : 0x63827d);
    const dash = this.solid(0x22262a);
    const glass = new THREE.MeshLambertMaterial({ color: 0x26323e, transparent: true, opacity: 0.35 });
    this.disposables.push({ mat: glass });
    // The south sill stays under the front door opening (local x -0.70..0.45).
    this.group.add(this.sbox(1.50, 0.28, 1.9, paint, X - 1.45, 0.54, Z));
    this.group.add(this.sbox(1.15, 0.28, 1.65, paint, X - 0.125, 0.54, Z - 0.125));
    this.group.add(this.sbox(1.15, 0.05, 0.25, paint, X - 0.125, 0.425, Z + 0.825));
    this.group.add(this.sbox(1.75, 0.28, 1.9, paint, X + 1.325, 0.54, Z));
    // beltline: hood / cabin walls / trunk deck, inset for a bevel
    this.group.add(this.sbox(1.34, 0.36, 1.84, paint, X - 1.37, 0.86, Z));
    this.group.add(this.sbox(2.5, 0.36, 0.4, paint, X + 0.55, 0.86, Z - 0.75));
    this.group.add(this.sbox(1.33, 0.36, 0.34, paint, X + 1.115, 0.86, Z + 0.78));
    this.group.add(this.sbox(0.26, 0.36, 1.84, paint, X + 1.91, 0.86, Z));
    // greenhouse: glass bands, pillars, roof (glass stays unbaked: transparent,
    // so its blend order must not get frozen by the merge)
    this.group.add(this.box(1.33, 0.38, 0.04, glass, X + 1.115, 1.23, Z + 0.78));
    this.group.add(this.box(2.5, 0.38, 0.04, glass, X + 0.55, 1.23, Z - 0.7));
    this.group.add(this.box(0.05, 0.38, 1.36, glass, X - 0.675, 1.23, Z));
    this.group.add(this.box(0.05, 0.38, 1.36, glass, X + 1.775, 1.23, Z));
    for (const [px, pz] of [[-0.7, 0.7], [-0.7, -0.7], [1.8, 0.7], [1.8, -0.7]] as [number, number][]) {
      this.group.add(this.sbox(0.09, 0.4, 0.1, paint, X + px, 1.23, Z + pz));
    }
    this.group.add(this.sbox(2.62, 0.08, 1.62, paint, X + 0.55, 1.46, Z));
    // cabin interior — the hide camera sits between the front seat backs at
    // the hide-spot anchor, so the cabin must not read hollow
    this.group.add(this.sbox(2.5, 0.05, 1.86, dark, X + 0.55, 0.685, Z));
    this.group.add(this.sbox(0.14, 0.22, 1.36, dash, X - 0.6, 0.91, Z));
    for (const sz of [-0.48, 0.48]) {
      this.group.add(this.sbox(0.14, 0.49, 0.4, seat, X + 0.25, 0.93, Z + sz));
      this.group.add(this.sbox(0.47, 0.12, 0.4, seat, X + 0.06, 0.74, Z + sz));
    }
    this.group.add(this.sbox(0.14, 0.52, 1.3, seat, X + 1.45, 0.94, Z));
    this.buildSedanControls(X - 0.39, Z, -1, seat, trim);
    // wheels: axis rotated to z so they actually roll, plus light hubs
    const tire = this.solid(0x14161a);
    const hub = this.mat(this.tex.metalWorn, 0xb0aa9c);
    for (const [wx, wz] of [[-1.4, 0.78], [1.4, 0.78], [-1.4, -0.78], [1.4, -0.78]] as [number, number][]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), tire);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(X + wx, 0.34, Z + wz);
      this.disposables.push({ geo: wheel.geometry });
      this.group.add(this.smesh(wheel));
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.26, 8), hub);
      cap.rotation.x = Math.PI / 2;
      cap.position.set(X + wx, 0.34, Z + wz);
      this.disposables.push({ geo: cap.geometry });
      this.group.add(this.smesh(cap));
    }
    // bumpers as light metal end caps, flush with the footprint
    this.group.add(this.sbox(0.16, 0.28, 1.72, trim, X - 2.12, 0.54, Z));
    this.group.add(this.sbox(0.16, 0.28, 1.72, trim, X + 2.12, 0.54, Z));
    // rust blister sits proud of the hood, clear of the hood face (no z-fighting)
    this.group.add(this.sbox(0.55, 0.03, 0.65, this.solid(0x8a4a32), X - 1.37, 1.07, Z + 0.2));
    this.group.add(this.sbox(0.015, 0.16, 0.5, this.solid(0xc6b99b), X + 2.0475, 0.8, Z));
    // headlight rims + tail lights, so the nose reads at night
    this.group.add(this.sbox(0.04, 0.16, 0.3, this.glassDark(0x6a6656), X - 2.205, 0.82, Z + 0.6));
    this.group.add(this.sbox(0.04, 0.16, 0.3, this.glassDark(0x6a6656), X - 2.205, 0.82, Z - 0.6));
    this.group.add(this.sbox(0.04, 0.12, 0.26, this.basic(0x5a1c1a), X + 2.205, 0.82, Z + 0.62));
    this.group.add(this.sbox(0.04, 0.12, 0.26, this.basic(0x5a1c1a), X + 2.205, 0.82, Z - 0.62));
  }

  private buildSouthFenceSedan(p: PropDef): void {
    // primer-brown/grey livery, rear facing west: the trunk is a mouth cut
    // through the rear deck + south flank right under the hide-spot's trunk
    // lid hinge, so the closed lid reads as a junker lid resting ajar
    const X = p.x;
    const Z = p.z;
    const paint = this.mat(this.tex.primerCar);
    const dark = this.solid(0x1a1d20);
    const trim = this.mat(this.tex.metalWorn, 0xc8c2b6);
    const seat = this.mat(this.tex.upholstery, this.map.id === "drivein" ? 0x98654f : 0x63827d);
    const dash = this.solid(0x22262a);
    const glass = new THREE.MeshLambertMaterial({ color: 0x26323e, transparent: true, opacity: 0.35 });
    this.disposables.push({ mat: glass });
    // lower hull: solid east of the trunk, rusted-open tub walls to the west
    this.group.add(this.sbox(3.54, 0.28, 1.9, paint, X + 0.27, 0.54, Z));
    this.group.add(this.sbox(0.54, 0.28, 1.35, paint, X - 1.77, 0.54, Z - 0.275));
    this.group.add(this.sbox(0.08, 0.28, 0.4, dark, X - 2.0, 0.54, Z + 0.75));
    this.group.add(this.sbox(0.46, 0.06, 0.55, dark, X - 1.73, 0.43, Z + 0.675));
    // trunk deck ring around the mouth; the deck top sits just under the lid
    this.group.add(this.sbox(1.14, 0.24, 1.35, paint, X - 1.47, 0.8, Z - 0.275));
    this.group.add(this.sbox(0.08, 0.24, 0.55, paint, X - 2.0, 0.8, Z + 0.675));
    this.group.add(this.sbox(0.6, 0.24, 1.9, paint, X - 1.2, 0.8, Z));
    // beltline: hood + cabin walls (the cabin is a ring so glass sees an interior)
    this.group.add(this.sbox(1.14, 0.36, 1.84, paint, X + 1.47, 0.86, Z));
    this.group.add(this.sbox(1.8, 0.36, 0.4, paint, X, 0.86, Z - 0.75));
    this.group.add(this.sbox(1.8, 0.36, 0.34, paint, X, 0.86, Z + 0.78));
    // greenhouse: glass bands, pillars, roof (glass stays unbaked: transparent,
    // so its blend order must not get frozen by the merge)
    this.group.add(this.box(1.8, 0.38, 0.04, glass, X, 1.23, Z + 0.7));
    this.group.add(this.box(1.8, 0.38, 0.04, glass, X, 1.23, Z - 0.7));
    this.group.add(this.box(0.05, 0.38, 1.36, glass, X + 0.875, 1.23, Z));
    this.group.add(this.box(0.05, 0.38, 1.36, glass, X - 0.875, 1.23, Z));
    for (const [px, pz] of [[-0.9, 0.7], [-0.9, -0.7], [0.9, 0.7], [0.9, -0.7]] as [number, number][]) {
      this.group.add(this.sbox(0.09, 0.4, 0.1, paint, X + px, 1.23, Z + pz));
    }
    this.group.add(this.sbox(2.0, 0.08, 1.62, paint, X, 1.46, Z));
    // cabin interior seen through the glass
    this.group.add(this.sbox(1.8, 0.04, 1.44, dark, X, 0.685, Z));
    this.group.add(this.sbox(0.14, 0.22, 1.36, dash, X + 0.72, 0.91, Z));
    this.group.add(this.sbox(0.14, 0.5, 1.3, seat, X - 0.62, 0.95, Z));
    for (const sz of [-0.43, 0.43]) {
      this.group.add(this.sbox(0.13, 0.45, 0.39, seat, X - 0.08, 0.91, Z + sz));
      this.group.add(this.sbox(0.42, 0.12, 0.39, seat, X + 0.06, 0.74, Z + sz));
    }
    this.buildSedanControls(X + 0.50, Z, 1, seat, trim);
    // wheels: rear-south tire is flat, rear-north hubcap is gone
    const tire = this.solid(0x14161a);
    const hub = this.mat(this.tex.metalWorn, 0xb0aa9c);
    for (const [wx, wz] of [[-1.4, 0.78], [1.4, 0.78], [-1.4, -0.78], [1.4, -0.78]] as [number, number][]) {
      const flat = wx < 0 && wz > 0;
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), tire);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(X + wx, flat ? 0.245 : 0.34, Z + wz);
      if (flat) wheel.scale.z = 0.72; // squash the vertical radius: reads as flat
      this.disposables.push({ geo: wheel.geometry });
      this.group.add(this.smesh(wheel));
      if (wx < 0 && wz < 0) continue; // missing hubcap
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.26, 8), hub);
      cap.rotation.x = Math.PI / 2;
      cap.position.set(X + wx, flat ? 0.245 : 0.34, Z + wz);
      if (flat) cap.scale.z = 0.72;
      this.disposables.push({ geo: cap.geometry });
      this.group.add(this.smesh(cap));
    }
    // bumpers as light metal end caps, flush with the footprint
    this.group.add(this.sbox(0.16, 0.28, 1.72, trim, X - 2.12, 0.54, Z));
    this.group.add(this.sbox(0.16, 0.28, 1.72, trim, X + 2.12, 0.54, Z));
    // primer delamination blister + plate above the rear bumper
    this.group.add(this.sbox(0.5, 0.03, 0.6, this.solid(0x8a4a32), X + 1.47, 1.07, Z - 0.2));
    this.group.add(this.sbox(0.015, 0.16, 0.5, this.solid(0xc6b99b), X - 2.0475, 0.8, Z - 0.2));
    // headlight rims + tail lights
    this.group.add(this.sbox(0.04, 0.16, 0.3, this.glassDark(0x6a6656), X + 2.205, 0.82, Z + 0.6));
    this.group.add(this.sbox(0.04, 0.16, 0.3, this.glassDark(0x6a6656), X + 2.205, 0.82, Z - 0.6));
    this.group.add(this.sbox(0.04, 0.12, 0.26, this.basic(0x5a1c1a), X - 2.045, 0.86, Z - 0.6));
  }

  /** A dead pickup: cab to the east (+x), open bed to the west under the hide
   *  spot's tonneau lid. Footprint p.w x p.d (4.8 x 2.1). */
  private buildPickup(p: PropDef): void {
    const X = p.x;
    const Z = p.z;
    const paint = this.mat(this.tex.primerCar, 0xd8d2c8);
    const dark = this.solid(0x1a1d20);
    const trim = this.mat(this.tex.metalWorn, 0xc8c2b6);
    const bed = this.mat(this.tex.metalWorn, 0x4a4038);
    const glass = new THREE.MeshLambertMaterial({ color: 0x26323e, transparent: true, opacity: 0.35 });
    this.disposables.push({ mat: glass });
    // hull + hood (east)
    this.group.add(this.sbox(4.7, 0.3, 1.9, paint, X, 0.56, Z));
    this.group.add(this.sbox(2.0, 0.3, 1.8, paint, X + 1.3, 0.86, Z));
    this.group.add(this.sbox(0.05, 0.03, 1.5, trim, X + 1.3, 1.015, Z));
    // cab: floor, back wall, pillars, roof, glass
    this.group.add(this.sbox(0.9, 0.05, 1.8, dark, X - 0.1, 0.72, Z));
    this.group.add(this.sbox(0.08, 0.7, 1.8, paint, X - 0.54, 1.06, Z));
    this.group.add(this.sbox(0.1, 0.62, 0.1, paint, X + 0.3, 1.07, Z + 0.85));
    this.group.add(this.sbox(0.1, 0.62, 0.1, paint, X + 0.3, 1.07, Z - 0.85));
    this.group.add(this.sbox(0.1, 0.62, 0.1, paint, X - 0.5, 1.07, Z + 0.85));
    this.group.add(this.sbox(0.1, 0.62, 0.1, paint, X - 0.5, 1.07, Z - 0.85));
    this.group.add(this.sbox(1.0, 0.08, 1.86, paint, X - 0.1, 1.42, Z));
    this.group.add(this.box(0.05, 0.42, 1.5, glass, X + 0.31, 1.13, Z));
    this.group.add(this.box(0.04, 0.36, 1.46, glass, X - 0.1, 1.13, Z + 0.92));
    this.group.add(this.box(0.04, 0.36, 1.46, glass, X - 0.1, 1.13, Z - 0.92));
    this.group.add(this.sbox(0.14, 0.22, 1.5, dark, X + 0.2, 0.92, Z));
    for (const sz of [-0.45, 0.45]) {
      this.group.add(this.sbox(0.14, 0.42, 0.42, this.solid(0x3d3a34), X - 0.3, 0.95, Z + sz));
      this.group.add(this.sbox(0.42, 0.1, 0.42, this.solid(0x3d3a34), X - 0.16, 0.74, Z + sz));
    }
    this.buildSedanControls(X + 0.1, Z + 0.45, 1, dark, trim);
    // bed: floor, side walls, tailgate, wheel humps
    this.group.add(this.sbox(1.8, 0.06, 1.8, bed, X - 1.45, 0.72, Z));
    this.group.add(this.sbox(1.8, 0.36, 0.1, paint, X - 1.45, 0.89, Z + 0.9));
    this.group.add(this.sbox(1.8, 0.36, 0.1, paint, X - 1.45, 0.89, Z - 0.9));
    this.group.add(this.sbox(0.1, 0.36, 1.9, paint, X - 2.35, 0.89, Z));
    this.group.add(this.sbox(0.5, 0.3, 0.5, bed, X - 1.6, 0.86, Z + 0.6));
    this.group.add(this.sbox(0.5, 0.3, 0.5, bed, X - 1.6, 0.86, Z - 0.6));
    // wheels
    const tire = this.solid(0x14161a);
    const hub = this.mat(this.tex.metalWorn, 0xb0aa9c);
    for (const [wx, wz] of [[-1.6, 0.86], [1.6, 0.86], [-1.6, -0.86], [1.6, -0.86]] as [number, number][]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), tire);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(X + wx, 0.34, Z + wz);
      this.disposables.push({ geo: wheel.geometry });
      this.group.add(this.smesh(wheel));
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.26, 8), hub);
      cap.rotation.x = Math.PI / 2;
      cap.position.set(X + wx, 0.34, Z + wz);
      this.disposables.push({ geo: cap.geometry });
      this.group.add(this.smesh(cap));
    }
    // bumpers, grille, lights
    this.group.add(this.sbox(0.16, 0.28, 1.9, trim, X + 2.4, 0.54, Z));
    this.group.add(this.sbox(0.16, 0.28, 1.9, trim, X - 2.4, 0.54, Z));
    this.group.add(this.sbox(0.06, 0.26, 1.0, dark, X + 2.335, 0.84, Z));
    this.group.add(this.sbox(0.04, 0.16, 0.3, this.glassDark(0x6a6656), X + 2.345, 0.86, Z + 0.68));
    this.group.add(this.sbox(0.04, 0.16, 0.3, this.glassDark(0x6a6656), X + 2.345, 0.86, Z - 0.68));
    this.group.add(this.sbox(0.04, 0.12, 0.26, this.basic(0x5a1c1a), X - 2.42, 0.86, Z + 0.7));
    this.group.add(this.sbox(0.04, 0.12, 0.26, this.basic(0x5a1c1a), X - 2.42, 0.86, Z - 0.7));
    this.group.add(this.sbox(0.6, 0.03, 0.7, this.solid(0x8a4a32), X + 1.4, 1.02, Z - 0.2));
  }

  /** A rusted motorhome: one long box, a banded stripe, a cab-over nose. */
  private buildRv(p: PropDef): void {
    const X = p.x;
    const Z = p.z;
    const shell = this.mat(this.tex.metalWorn, 0xd2cbb8);
    const band = this.mat(this.tex.metalWorn, 0x9a5a3a);
    const dark = this.solid(0x1a1d20);
    const glass = new THREE.MeshLambertMaterial({ color: 0x26323e, transparent: true, opacity: 0.35 });
    this.disposables.push({ mat: glass });
    this.group.add(this.sbox(p.w, 1.9, p.d, shell, X, 1.36, Z));
    this.group.add(this.sbox(p.w + 0.02, 0.2, p.d + 0.02, band, X, 1.02, Z));
    this.group.add(this.sbox(p.w + 0.02, 0.08, p.d + 0.02, band, X, 1.5, Z));
    this.group.add(this.sbox(p.w - 0.2, 0.12, p.d - 0.2, this.mat(this.tex.corrugated), X, 2.36, Z));
    // cab-over nose to the east + windshield
    this.group.add(this.sbox(0.5, 1.0, p.d - 0.1, shell, X + p.w / 2 + 0.2, 1.75, Z));
    this.group.add(this.box(0.05, 0.5, p.d - 0.5, glass, X + p.w / 2 + 0.46, 1.75, Z));
    this.group.add(this.sbox(0.2, 0.35, p.d, dark, X + p.w / 2 + 0.02, 0.62, Z));
    // side windows + door + awning rail
    for (const wx of [-1.7, -0.4, 0.9]) {
      this.group.add(this.box(1.0, 0.5, 0.04, glass, X + wx, 1.72, Z + p.d / 2 + 0.015));
      this.group.add(this.box(1.0, 0.5, 0.04, glass, X + wx, 1.72, Z - p.d / 2 - 0.015));
    }
    this.group.add(this.sbox(0.7, 1.6, 0.04, band, X + 1.9, 1.2, Z + p.d / 2 + 0.02));
    this.group.add(this.sbox(p.w - 0.4, 0.08, 0.1, dark, X, 2.3, Z + p.d / 2 + 0.08));
    // wheels
    const tire = this.solid(0x14161a);
    const hub = this.mat(this.tex.metalWorn, 0xb0aa9c);
    for (const [wx, wz] of [[-1.8, 0.95], [1.8, 0.95], [-1.8, -0.95], [1.8, -0.95]] as [number, number][]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.24, 10), tire);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(X + wx, 0.4, Z + wz);
      this.disposables.push({ geo: wheel.geometry });
      this.group.add(this.smesh(wheel));
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.28, 8), hub);
      cap.rotation.x = Math.PI / 2;
      cap.position.set(X + wx, 0.4, Z + wz);
      this.disposables.push({ geo: cap.geometry });
      this.group.add(this.smesh(cap));
    }
    this.group.add(this.sbox(1.2, 0.03, 0.9, this.solid(0x8a4a32), X - 0.6, 2.315, Z + 0.3));
  }

  private buildSedanControls(x: number, z: number, forward: number, rubber: THREE.Material, trim: THREE.Material): void {
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.023, 6, 16), rubber);
    wheel.position.set(x, 1.02, z - forward * 0.43);
    wheel.rotation.y = Math.PI / 2;
    this.disposables.push({ geo: wheel.geometry });
    this.group.add(this.smesh(wheel));
    this.group.add(this.sbox(0.04, 0.035, 0.27, trim, x, 1.02, wheel.position.z));
    this.group.add(this.sbox(0.27, 0.16, 0.17, rubber, x - forward * 0.22, 0.76, z));
    this.group.add(this.sbox(0.026, 0.13, 0.026, trim, x - forward * 0.22, 0.89, z));
    this.group.add(this.sbox(0.07, 0.06, 0.065, rubber, x - forward * 0.22, 0.97, z));
  }

  // -------------------------------------------------------- hide-spot doors
  private buildHideSpotDoors(): void {
    for (const s of this.map.hideSpots) {
      const g = new THREE.Group();
      // dome light: the whole point of a car door is the light that comes on
      // when it swings — it lights the cabin/trunk while you climb in AND
      // makes the open door readable from outside at night. It dies when the
      // door latches shut behind you (see animateHideDoors).
      let dome: THREE.PointLight | null = null;
      const teal = (s.paint ?? (s.id === "carA" ? "teal" : "primer")) === "teal";
      if (s.kind === "car") {
        // driver door, hinged at its front edge, swings out; wears the
        // junker's body paint (see the sedan builders)
        const paint = this.mat(teal ? this.tex.junkerTeal : this.tex.primerCar);
        const trim = this.solid(0x242827);
        const glass = new THREE.MeshLambertMaterial({ color: 0x26323e, transparent: true, opacity: 0.26, depthWrite: false });
        this.disposables.push({ mat: glass });
        g.add(this.box(1.14, 0.57, 0.07, paint, 0.57, -0.14, 0));
        g.add(this.box(1.08, 0.33, 0.035, glass, 0.57, 0.27, 0));
        g.add(this.box(1.14, 0.035, 0.055, trim, 0.57, 0.45, 0));
        for (const edge of [0.03, 1.11]) g.add(this.box(0.04, 0.34, 0.065, trim, edge, 0.28, 0));
        g.add(this.box(0.15, 0.038, 0.065, trim, 0.98, 0.035, 0.055));
        // door card + armrest on the inner face, so the shut door has an inside
        g.add(this.box(1.1, 0.5, 0.03, trim, 0.57, -0.15, -0.05));
        g.add(this.box(0.5, 0.05, 0.09, this.solid(0x3d3a34), 0.62, -0.02, -0.1));
        g.position.set(s.doorX, 0.95, s.doorZ);
        dome = new THREE.PointLight(teal ? 0xE6AD61 : 0x9fc4d8, 0, 4.5, 1.6);
        dome.position.set(s.x, 1.3, s.z);
        this.group.add(dome);
      } else {
        // lid, hinged at the body edge, tips up; sized per spot so it
        // actually covers the tub it belongs to (dumpster >> sedan trunk)
        const lidW = s.lidW ?? 1.5;
        const lidD = s.lidD ?? 0.75;
        const lidY = s.lidY ?? 0.95;
        const paint = s.id === "dump1" ? this.mat(this.tex.metalWorn, 0x2f4636) : this.mat(this.tex.primerCar);
        g.add(this.box(lidW, 0.08, lidD, paint, 0, 0, lidD / 2 + 0.005));
        g.add(this.box(0.5, 0.05, 0.06, this.solid(0x14161a), 0, 0.03, lidD / 2 - 0.15));
        // stiffening ribs so a big lid reads as sheet metal, not a plank
        if (lidD > 1) {
          for (const rx of [-lidW * 0.3, lidW * 0.3]) g.add(this.box(0.05, 0.04, lidD - 0.1, paint, rx, 0.06, lidD / 2));
        }
        g.position.set(s.doorX, lidY, s.doorZ);
        if (s.id !== "dump1") {
          // a trunk/bed tub is pitch black from inside — a cold light (the
          // dumpster stays dark; the bug-lamp already marks it)
          dome = new THREE.PointLight(0x9fc4d8, 0, 3.5, 1.6);
          dome.position.set(s.x, lidY + 0.4, s.z);
          this.group.add(dome);
        }
      }
      g.rotation.y = s.doorYaw;
      this.group.add(g);
      this.hideDoors.set(s.id, { group: g, kind: s.kind, baseYaw: s.doorYaw, dome, occupied: false, mode: "closed", t: 0 });
    }
  }

  /** engine syncs this from replicated player.hidden flags every frame */
  setHideOccupied(spotId: string, occupied: boolean): void {
    const d = this.hideDoors.get(spotId);
    if (d) d.occupied = occupied;
  }

  /** drop every hide door back to shut (title / site swap) */
  resetHideDoors(): void {
    for (const d of this.hideDoors.values()) {
      d.occupied = false;
      d.mode = "closed";
      d.t = 0;
      if (d.kind === "car") d.group.rotation.y = d.baseYaw;
      else d.group.rotation.x = 0;
      if (d.dome) d.dome.intensity = 0;
    }
  }

  /**
   * Door / lid state machine. The old behaviour held every leaf wide open for
   * as long as someone was inside — a car with its driver door standing open.
   * Now a car door behaves like a door:
   *  enter: swings open, stands HIDE_OPEN_S, then latches shut behind you and
   *         the dome light dies (you watch through the glass);
   *  exit:  swings open, stands HIDE_EXIT_S, then swings shut on its own.
   * Lids (trunks, the pickup bed, the dumpster) keep standing open while you
   * are inside — they are the only way to watch the lot from a trunk — and
   * close themselves after you climb out.
   */
  private animateHideDoors(dt: number): void {
    const k = 1 - Math.exp(-8 * dt);
    for (const d of this.hideDoors.values()) {
      const occupied = d.occupied;
      if (d.mode === "closed" && occupied) { d.mode = "enter"; d.t = 0; }
      else if (d.mode === "enter" && !occupied) { d.mode = "exit"; d.t = 0; }
      else if (d.mode === "settle" && !occupied) { d.mode = "exit"; d.t = 0; }
      else if (d.mode === "exit" && occupied) { d.mode = "enter"; d.t = 0; }
      d.t += dt;
      if (d.mode === "enter" && d.t >= HIDE_OPEN_S) d.mode = "settle";
      else if (d.mode === "exit" && d.t >= HIDE_EXIT_S) d.mode = "closed";
      const car = d.kind === "car";
      const wide = car ? -1.35 : -1.25;
      const open = d.mode === "enter" || d.mode === "exit";
      const ajar = !car && d.mode === "settle"; // lid propped open while occupied
      const target = open || ajar ? wide : 0;
      if (car) {
        d.group.rotation.y += (d.baseYaw + target - d.group.rotation.y) * k;
      } else {
        d.group.rotation.x += (target - d.group.rotation.x) * k;
      }
      // dome light: full while the leaf moves, a low glow inside an open lid,
      // out entirely once a car door has latched
      const glow = open ? 3.4 : ajar ? 1.3 : 0;
      if (d.dome) d.dome.intensity += (glow - d.dome.intensity) * k;
    }
  }

  // ------------------------------------------------------------------ lamps
  private groundPool(color: string, radius: number, x: number, z: number, alpha = 0.5): void {
    // additive pool decal — guarantees a readable pool on the asphalt no
    // matter how the tonemapping treats the physical falloff
    const tex = this.tex.decal(256, (ctx, sz) => {
      const g = ctx.createRadialGradient(sz / 2, sz / 2, 2, sz / 2, sz / 2, sz / 2);
      g.addColorStop(0, color);
      g.addColorStop(0.55, color.replace(/[\d.]+\)$/, `${alpha * 0.35})`));
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, sz, sz);
    });
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.032, z);
    this.group.add(m);
    this.poweredPools.push(m);
    this.disposables.push({ geo: m.geometry, mat, tex });
  }

  private buildLamps(): void {
    const th = this.theme;
    this.map.lamps.forEach((l, li) => {
      // poles are static scenery and bake; heads stay out — their material is
      // recolored by the flicker loop below
      this.group.add(this.sbox(0.16, 4.6, 0.16, this.solid(0x2e3034), l.x, 2.3, l.z));
      const headMat = new THREE.MeshBasicMaterial({ color: th.lampColor });
      this.disposables.push({ mat: headMat });
      const head = this.box(0.7, 0.25, 0.7, headMat, l.x, 4.65, l.z);
      this.group.add(head);
      // an arm so the head hangs over the lot instead of sitting on the pole
      this.group.add(this.sbox(0.9, 0.08, 0.12, this.solid(0x2e3034), l.x, 4.62, l.z));
      const light = new THREE.PointLight(th.lampColor, 38, 24, 1.6);
      light.position.set(l.x, 4.4, l.z);
      this.group.add(light);
      this.managed.push({ light, range: 24 });
      this.lamps.push({ light, head });
      this.groundPool(th.lampGlow, 5.6, l.x, l.z);
      // sodium-arc buzz: the second lamp is dying
      this.flickers.push({ light, mat: headMat, base: 38, style: li === 1 ? 2 : 1, seed: l.x });
    });
    // warm porch bulbs over the front doors — the facade reads from the lot
    for (const p of th.porches) {
      const bulbMat = new THREE.MeshBasicMaterial({ color: p.works ? PAL.tungsten : 0x2a2318 });
      this.disposables.push({ mat: bulbMat });
      this.group.add(this.box(0.22, 0.16, 0.22, bulbMat, p.x, 2.5, p.z));
      if (p.works) {
        const l = this.pointLight(0xE6AD61, 7.5, 8.5, p.x, 2.45, p.z + 0.12);
        this.flickers.push({ light: l, mat: bulbMat, base: 7.5, style: 0, seed: p.x });
        this.groundPool("rgba(230,173,97,0.42)", 2.2, p.x, p.z + 0.5, 0.42);
      }
    }
  }

  // ---------------------------------------------------------- interior lights
  private buildInteriorLights(): void {
    // Fixtures stay out of the bakeStatic merge: their tube/bulb materials are
    // recolored every frame by the flicker loop and must stay on live meshes.
    for (const s of this.theme.lights) {
      let mat: THREE.MeshBasicMaterial | null = null;
      const fixture = s.fixture ?? "none";
      if (fixture === "tube") {
        const len = s.len ?? 1.3;
        this.group.add(this.box(len, 0.1, 0.28, this.solid(0x3a3f44), s.x, s.y + 0.06, s.z));
        mat = new THREE.MeshBasicMaterial({ color: 0xdfe8ea });
        this.disposables.push({ mat });
        this.group.add(this.box(len - 0.15, 0.05, 0.18, mat, s.x, s.y, s.z));
      } else if (fixture === "bulb") {
        mat = new THREE.MeshBasicMaterial({ color: 0xe6c489 });
        this.disposables.push({ mat });
        this.group.add(this.box(0.2, 0.26, 0.2, mat, s.x, s.y + 0.06, s.z));
      }
      const light = this.pointLight(s.color, s.intensity, 11, s.x, s.y - 0.15, s.z, s.essential);
      this.flickers.push({ light, mat, base: s.intensity, style: s.style, seed: s.seed ?? s.x });
    }
    for (const p of this.theme.pools) {
      this.groundPool(p.color, p.radius, p.x, p.z, p.alpha ?? 0.5);
    }
  }

  // ---------------------------------------------------------- room dressing
  private buildRoomDressing(): void {
    if (this.map.id === "drivein") this.buildDriveinDressing();
    else this.buildMotelDressing();
  }

  /** Pale Lantern motel: beds, reception desk, ice machine, garage bay. */
  private buildMotelDressing(): void {
    const bed = (cx: number, cz: number, stripped: boolean): void => {
      const frame = this.mat(this.tex.wood, 0x8a7a5e);
      this.group.add(this.sbox(2.4, 0.3, 1.15, frame, cx, 0.15, cz));
      this.group.add(this.sbox(0.12, 1.0, 1.15, frame, cx - 1.14, 0.5, cz));
      if (!stripped) {
        this.group.add(this.sbox(2.2, 0.22, 1.0, this.solid(0x8d8578), cx + 0.05, 0.4, cz));
        this.group.add(this.sbox(0.5, 0.14, 0.7, this.solid(0xc8c2b0), cx - 0.75, 0.55, cz));
        // Folded runner across the foot of the bed.
        this.group.add(this.sbox(0.48, 0.045, 1.04, this.mat(this.tex.carpet), cx + 0.82, 0.635, cz));
        // slept-in lump
        this.group.add(this.sbox(1.2, 0.16, 0.8, this.mat(this.tex.upholstery, 0x937566), cx + 0.45, 0.53, cz));
      }
    };
    // R1: intact bed + nightstand
    bed(-16.9, -13.5, false);
    this.group.add(this.sbox(0.55, 0.55, 0.45, this.mat(this.tex.wood), -18.7, 0.28, -13.6));
    // R2: bed + TV dresser (screen dead)
    bed(-12.2, -13.5, false);
    this.group.add(this.sbox(1.7, 0.75, 0.5, this.mat(this.tex.wood, 0x9a8a70), -12.2, 0.38, -14.5));
    this.group.add(this.sbox(0.85, 0.55, 0.3, this.solid(0x22262c), -12.2, 1.03, -14.5));
    this.group.add(this.sbox(0.7, 0.42, 0.04, this.glassDark(0x0c141c), -12.2, 1.03, -14.33));
    // R3: armchair + the lit floor lamp
    this.group.add(this.sbox(0.85, 0.75, 0.8, this.solid(0x5a4a3c), -6.8, 0.38, -13.2));
    this.group.add(this.sbox(0.85, 0.5, 0.22, this.solid(0x4c3e32), -6.8, 0.85, -12.9));
    this.group.add(this.sbox(0.08, 1.5, 0.08, this.solid(0x2e2a26), -2.1, 0.75, -14.3));
    this.group.add(this.sbox(0.42, 0.3, 0.42, this.basic(PAL.tungsten), -2.1, 1.6, -14.3));
    // R4: stripped frame + cardboard boxes
    bed(3.4, -13.4, true);
    const card = this.solid(0x6a5a44);
    this.group.add(this.sbox(0.8, 0.6, 0.6, card, 1.6, 0.3, -14.2));
    this.group.add(this.sbox(0.6, 0.45, 0.5, card, 1.7, 0.82, -14.25));
    // ENTRY reception: desk + key rack + wall clock
    this.group.add(this.sbox(2.4, 1.05, 0.7, this.mat(this.tex.wood, 0x8d7a5c), 8.2, 0.53, -13.6));
    this.group.add(this.sbox(2.5, 0.08, 0.8, this.mat(this.tex.wood, 0xa08c68), 8.2, 1.08, -13.6));
    this.group.add(this.sbox(1.1, 0.7, 0.06, this.mat(this.tex.wood, 0x7a684e), 9.4, 1.9, -14.8));
    for (let i = 0; i < 6; i++) {
      this.group.add(this.sbox(0.07, 0.16, 0.04, this.solid(0xb9975a), 9.05 + i * 0.15, 1.72, -14.76));
    }
    const clockFace = new THREE.Mesh(new THREE.CircleGeometry(0.28, 16), this.basic(0xd8d2c0));
    clockFace.position.set(6.4, 2.2, -14.82);
    this.disposables.push({ geo: clockFace.geometry });
    this.group.add(this.smesh(clockFace));
    this.group.add(this.sbox(0.03, 0.2, 0.02, this.solid(0x22262c), 6.4, 2.28, -14.8));
    // corridor: ice machine against the north wall
    this.group.add(this.sbox(1.1, 1.6, 0.75, this.mat(this.tex.metalWorn, 0x7a8a94), -20.3, 0.8, -17.5));
    this.group.add(this.sbox(0.5, 0.3, 0.04, this.glassDark(0x9fd8e8), -20.3, 1.1, -17.1));
    // MAINT: pipes along the north wall
    const pipeMat = this.mat(this.tex.metalWorn, 0x9a8a74);
    for (const [y, r] of [[2.1, 0.09], [2.5, 0.07]] as [number, number][]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 6.6, 8), pipeMat);
      pipe.rotation.z = Math.PI / 2;
      pipe.position.set(-10, y, -23.8);
      this.disposables.push({ geo: pipe.geometry });
      this.group.add(this.smesh(pipe));
    }
    // BOILER: gauge + valve wheel
    this.group.add(this.sbox(0.35, 0.35, 0.1, this.basic(PAL.rust), -3.9, 1.5, -21.55));
    // STORAGE: stacked boxes
    this.group.add(this.sbox(0.9, 0.7, 0.7, this.solid(0x5c5244), 8.6, 0.35, -19.2));
    this.group.add(this.sbox(0.7, 0.5, 0.6, this.solid(0x6a5a44), 8.5, 0.95, -19.3));
    this.group.add(this.sbox(0.8, 0.6, 0.7, this.solid(0x5c5244), 6.9, 0.3, -19.4));
    // GARAGE: tool board over the bench, oil drums, rolled-up bay door
    const board = this.mat(this.tex.wood, 0x6a5a44);
    this.group.add(this.sbox(3.2, 1.2, 0.08, board, 23, 1.9, -19.9));
    const toolDark = this.solid(0x1c2024);
    for (let i = 0; i < 7; i++) {
      this.group.add(this.sbox(0.06, 0.34 + (i % 3) * 0.12, 0.04, toolDark, 21.9 + i * 0.38, 1.9 + (i % 2) * 0.28, -19.84));
    }
    for (const [dx, dz] of [[28.6, -17.6], [27.7, -18.3]] as [number, number][]) {
      this.scyl(0.42, 1.1, this.mat(this.tex.metalWorn, 0xa55235), dx, 0.55, dz);
    }
    const slats = this.mat(this.tex.metalWorn, 0x8a8478);
    for (let i = 0; i < 5; i++) {
      this.group.add(this.sbox(8, 0.28, 0.18, slats, 23, 3.35 + i * 0.3, -4.1));
    }
    // reception ceiling fan (spins in update)
    this.fan = this.buildFan(7.5, 2.85, -11.5);
  }

  /** Starlite drive-in: snack bar, kitchen, reels, projection, office, cold
   *  store, the generator shed and the playground. */
  private buildDriveinDressing(): void {
    const wood = (tint: number) => this.mat(this.tex.wood, tint);
    const steel = this.mat(this.tex.metalWorn, 0x8a8478);
    const dark = this.solid(0x1c2024);
    const card = this.solid(0x6a5a44);
    // SNACK BAR: a long counter, stools, a popcorn machine, a soda fountain
    this.group.add(this.sbox(3.0, 0.08, 0.7, steel, 1.0, 1.02, -10.2));
    this.group.add(this.sbox(2.9, 0.98, 0.6, wood(0x8d7a5c), 1.0, 0.49, -10.2));
    for (const sx of [-0.2, 0.8, 1.8]) {
      this.scyl(0.05, 0.62, dark, sx, 0.31, -9.5);
      this.group.add(this.sbox(0.36, 0.08, 0.36, this.solid(0x7a2e2a), sx, 0.66, -9.5));
    }
    this.group.add(this.sbox(0.7, 0.9, 0.6, this.mat(this.tex.metalWorn, 0xb04a3c), -0.9, 1.5, -10.3));
    this.group.add(this.sbox(0.5, 0.45, 0.44, this.glassDark(0xbfe8d9), -0.9, 1.68, -10.05));
    this.group.add(this.sbox(0.5, 0.12, 0.44, this.basic(0xd8d2c0), -0.9, 1.98, -10.05));
    this.group.add(this.sbox(0.6, 0.7, 0.45, steel, 2.4, 1.4, -10.3));
    for (const ox of [-0.15, 0.15]) this.group.add(this.sbox(0.08, 0.2, 0.08, dark, 2.4 + ox, 1.0, -10.12));
    // menu board behind the counter
    this.group.add(this.sbox(3.4, 1.0, 0.06, this.solid(0x22262c), 1.0, 2.35, -15.78));
    this.textPanel([
      { text: "STARLITE  •  SNACK BAR", color: "#eab777", fy: 0.23, fh: 0.22 },
      { text: "BUTTER POPCORN     75¢", color: "#dad2b6", fy: 0.54, fh: 0.16 },
      { text: "CHERRY SODA        50¢", color: "#dad2b6", fy: 0.79, fh: 0.16 },
    ], 3.25, 0.92, 1, 2.35, -15.74);
    // KITCHEN: steel prep tables, a tall fridge, a stack of trays
    this.group.add(this.sbox(2.6, 0.08, 0.8, steel, 8.8, 0.92, -15.2));
    this.group.add(this.sbox(2.5, 0.86, 0.7, this.mat(this.tex.metalWorn, 0x6a6258), 8.8, 0.43, -15.2));
    this.group.add(this.sbox(1.0, 2.0, 0.8, this.solid(0x9aa0a8), 10.3, 1.0, -9.0));
    this.group.add(this.sbox(0.08, 0.5, 0.04, dark, 9.85, 1.2, -9.42));
    for (let i = 0; i < 4; i++) this.group.add(this.sbox(0.5, 0.05, 0.36, steel, 4.7, 0.9 + i * 0.07, -9.2));
    // STOREROOM: crates between the shelves
    for (const [cx, cz, s] of [[13.6, -13.4, 0.7], [14.6, -13.0, 0.6], [13.9, -12.4, 0.5], [15.3, -9.6, 0.6]] as [number, number, number][]) {
      this.group.add(this.sbox(s, s * 0.7, s, card, cx, s * 0.35, cz));
    }
    this.group.add(this.sbox(0.6, 0.4, 0.6, card, 14.2, 0.95, -13.1));
    // REEL CORRIDOR: film cans on a rack along the back wall
    this.group.add(this.sbox(5.5, 0.08, 0.5, steel, 7.8, 1.15, -19.55));
    this.group.add(this.sbox(5.5, 0.08, 0.5, steel, 7.8, 0.6, -19.55));
    for (let i = 0; i < 9; i++) {
      this.scyl(0.24, 0.06, this.mat(this.tex.metalWorn, 0x4a4038), 5.5 + i * 0.58, 1.32, -19.55, 12).rotation.x = Math.PI / 2;
      if (i % 2 === 0) this.scyl(0.24, 0.06, this.mat(this.tex.metalWorn, 0x4a4038), 5.5 + i * 0.58, 0.78, -19.55, 12).rotation.x = Math.PI / 2;
    }
    // PROJECTION: reel shelf + a lit port looking at the screen
    this.group.add(this.sbox(0.08, 1.7, 0.08, dark, -1.4, 0.85, -21.0));
    this.group.add(this.sbox(0.08, 1.7, 0.08, dark, -0.4, 0.85, -21.0));
    for (const y of [0.6, 1.2]) this.group.add(this.sbox(1.1, 0.06, 0.5, steel, -0.9, y, -21.0));
    this.group.add(this.sbox(0.5, 0.3, 0.05, this.basic(0xcfe0e8), 1.5, 1.45, -23.82));
    // OFFICE: desk, chair, filing cabinets, pinboard
    this.group.add(this.sbox(1.8, 0.75, 0.8, wood(0x8d7a5c), 6.6, 0.38, -21.2));
    this.group.add(this.sbox(1.9, 0.07, 0.9, wood(0xa08c68), 6.6, 0.79, -21.2));
    this.group.add(this.sbox(0.5, 0.5, 0.5, this.solid(0x3d3a34), 6.6, 0.45, -20.3));
    this.group.add(this.sbox(0.5, 0.55, 0.1, this.solid(0x3d3a34), 6.6, 0.95, -20.05));
    this.group.add(this.sbox(0.5, 1.3, 0.6, this.mat(this.tex.metalWorn, 0x7a8a94), 10.4, 0.65, -22.4));
    this.group.add(this.sbox(0.5, 1.3, 0.6, this.mat(this.tex.metalWorn, 0x7a8a94), 10.4, 0.65, -21.7));
    this.group.add(this.sbox(1.6, 1.0, 0.05, wood(0x6a5a44), 8.0, 1.9, -23.8));
    for (let i = 0; i < 6; i++) this.group.add(this.sbox(0.22, 0.3, 0.01, this.basic(i % 2 ? 0xd8d2c0 : 0xb04a3c), 7.4 + (i % 3) * 0.5, 1.7 + Math.floor(i / 3) * 0.42, -23.76));
    this.fan = this.buildFan(8, 2.9, -22);
    // COLD STORE: hanging strip curtain + shelving
    for (let i = 0; i < 6; i++) {
      this.group.add(this.sbox(0.18, 1.9, 0.03, this.solid(0x9fb8c4), 13.9 + i * 0.2, 1.1, -20.2));
    }
    this.group.add(this.sbox(3.0, 0.08, 0.6, steel, 13.2, 1.2, -23.5));
    this.group.add(this.sbox(3.0, 0.08, 0.6, steel, 13.2, 0.65, -23.5));
    // GENERATOR SHED: tool board, drums, cable drum
    this.group.add(this.sbox(2.6, 1.2, 0.08, wood(0x6a5a44), 26.6, 1.9, -23.8));
    for (let i = 0; i < 6; i++) this.group.add(this.sbox(0.06, 0.3 + (i % 3) * 0.1, 0.04, dark, 25.7 + i * 0.36, 1.9 + (i % 2) * 0.26, -23.74));
    for (const [dx, dz] of [[30.8, -22.6], [30.0, -23.2]] as [number, number][]) {
      this.scyl(0.42, 1.1, this.mat(this.tex.metalWorn, 0xa55235), dx, 0.55, dz);
    }
    this.scyl(0.6, 0.5, wood(0x8a7a5e), 25.0, 0.25, -17.6, 12).rotation.z = Math.PI / 2;
    // IMPOUND: a hand-painted board on the pen fence (north face, toward the lot)
    this.textPanel(
      [{ text: "IMPOUND", color: "#2a2118", fy: 0.5, fh: 0.62 }],
      2.0, 0.6, 30.5, 1.5, 3.82, Math.PI, "#b3a688",
    );
    // PLAYGROUND: a slide and a seesaw beside the dome
    const play = this.solid(0x8a4a3a);
    const slide = this.box(0.7, 0.08, 3.2, this.mat(this.tex.metalWorn, 0x9aa0a8), -4.6, 0.9, 22.6);
    slide.rotation.x = -0.5;
    this.smesh(slide);
    for (const sx of [-4.95, -4.25]) {
      this.group.add(this.sbox(0.1, 1.9, 0.1, play, sx, 0.95, 21.3));
      this.group.add(this.sbox(0.1, 0.6, 0.1, play, sx, 0.3, 23.9));
    }
    this.group.add(this.sbox(1.0, 0.1, 1.0, this.mat(this.tex.metalWorn, 0x7c7468), -4.6, 1.85, 21.3));
    this.group.add(this.sbox(0.1, 1.2, 0.1, dark, -12.5, 0.6, 22.5));
    const seesaw = this.box(3.4, 0.08, 0.4, wood(0xb0a084), -12.5, 1.15, 22.5);
    seesaw.rotation.z = 0.22;
    this.smesh(seesaw);
    // marquee letters over the snack-bar awning
    this.textPanel(
      [
        { text: "STARLITE", color: PAL.tungsten, fy: 0.36, fh: 0.5 },
        { text: "SNACK BAR", color: "#d8d2c0", fy: 0.8, fh: 0.3 },
      ],
      5.0, 1.1, 8, 3.0, -4.78,
    );
  }

  /** ceiling fan: three blades on holders, spun in update() */
  private buildFan(x: number, y: number, z: number): THREE.Group {
    const fan = new THREE.Group();
    const bladeMat = this.solid(0x4a4440);
    for (let i = 0; i < 3; i++) {
      const blade = this.box(1.05, 0.04, 0.16, bladeMat, 0.55, 0, 0);
      blade.rotation.y = (i / 3) * Math.PI * 2;
      const holder = new THREE.Group();
      holder.rotation.y = (i / 3) * Math.PI * 2;
      blade.position.set(0.55, 0, 0);
      holder.add(blade);
      fan.add(holder);
    }
    this.group.add(this.sbox(0.06, 0.3, 0.06, this.solid(0x3a3d42), x, y + 0.15, z));
    fan.position.set(x, y, z);
    this.group.add(fan);
    return fan;
  }

  // ------------------------------------------------------------------ sign
  private buildSign(): void {
    type SignLine = [string, number, number, number, boolean[]];
    interface SignSpec {
      x: number;
      z: number;
      rotY: number;
      lines: SignLine[];
      strip: [string, string];
      strip2: string;
    }
    const spec: SignSpec = this.map.id === "drivein"
      ? { x: -13, z: 6.5, rotY: -0.35, lines: [["STAR", 110, 64, 56, [false, false, true, false]], ["LITE", 210, 48, 34, [false, false, false, false]]], strip: ["CLOSED", "FOR SEASON"], strip2: "#3a2a20" }
      : { x: -13, z: -2.5, rotY: 0.35, lines: [["PALE", 110, 64, 56, [false, true, false, false]], ["LANTERN", 210, 48, 34, [false, false, true, false, false, false, false]]], strip: ["NO", "VACANCY"], strip2: PAL.tungsten };
    const g = new THREE.Group();
    const pole = this.box(0.35, 6.5, 0.35, this.mat(this.tex.metalWorn, 0x5a5a60), 0, 3.25, 0);
    g.add(pole);
    // double-sided cabinet
    const cabinet = this.box(2.6, 4.4, 0.5, this.solid(0x2a2228), 0, 5.3, 0);
    g.add(cabinet);
    if (this.map.id === "motel") {
      const frame = this.solid(0x3a2e28);
      const amberGlass = this.glassDark(0xa4723f);
      g.add(this.box(0.82, 0.79, 0.48, amberGlass, 0, 7.85, 0));
      g.add(this.box(1.07, 0.16, 0.65, frame, 0, 7.47, 0));
      g.add(this.box(1.17, 0.22, 0.72, frame, 0, 8.28, 0));
      g.add(this.box(0.4, 0.21, 0.38, frame, 0, 8.49, 0));
    }
    const signTex = (): THREE.CanvasTexture => {
      const c = document.createElement("canvas");
      c.width = 256;
      c.height = 512;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#181016";
      ctx.fillRect(0, 0, 256, 512);
      ctx.textAlign = "center";
      const lit = (ch: string, x: number, y: number, on: boolean, fontPx: number): void => {
        ctx.font = `bold ${fontPx}px monospace`;
        if (on) {
          ctx.shadowColor = PAL.tungsten;
          ctx.shadowBlur = 18;
          ctx.fillStyle = PAL.tungsten;
        } else {
          ctx.shadowBlur = 0;
          ctx.fillStyle = "#3a2a20";
        }
        ctx.fillText(ch, x, y);
        ctx.shadowBlur = 0;
      };
      // keep every letter inside the 256px canvas: 7 letters * 34px <= 256
      const word = (w: string, y: number, deads: boolean[], fontPx: number, gap: number): void => {
        const x0 = 128 - ((w.length - 1) * gap) / 2;
        for (let i = 0; i < w.length; i++) lit(w[i]!, x0 + i * gap, y, !deads[i], fontPx);
      };
      for (const [w, y, fontPx, gap, deads] of spec.lines) word(w, y, deads, fontPx, gap);
      // status strip
      ctx.fillStyle = "#101018";
      ctx.fillRect(48, 300, 160, 84);
      ctx.font = "bold 30px monospace";
      ctx.shadowColor = PAL.red;
      ctx.shadowBlur = 10;
      ctx.fillStyle = "#d84a3c";
      ctx.fillText(spec.strip[0]!, 128, 336);
      ctx.shadowColor = spec.strip2;
      ctx.font = "bold 24px monospace";
      ctx.fillStyle = spec.strip2;
      ctx.fillText(spec.strip[1]!, 128, 372);
      ctx.shadowBlur = 0;
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    };
    const st = signTex();
    this.disposables.push({ tex: st });
    const signMat = new THREE.MeshBasicMaterial({ map: st, transparent: true });
    this.disposables.push({ mat: signMat });
    const face1 = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 4.2), signMat);
    face1.position.set(0, 5.3, 0.27);
    const face2 = face1.clone();
    face2.position.z = -0.27;
    face2.rotation.y = Math.PI;
    g.add(face1, face2);
    this.disposables.push({ geo: face1.geometry });
    g.position.set(spec.x, 0, spec.z);
    g.rotation.y = spec.rotY;
    g.rotation.z = 0.015; // storm damage lean
    this.group.add(g);
    this.signGroup = g;
    this.signMaterial = signMat;
    const l = this.pointLight(0xE6AD61, 7, 10, spec.x, 4.8, spec.z - 0.4);
    this.flickers.push({ light: l, mat: null, base: 7, style: 1, seed: 13 });
  }

  // ---------------------------------------------------------- atmosphere fx
  private buildAtmosphere(): void {
    if (this.lowQuality) return;
    // dust motes drifting in the lit interiors
    for (const d of this.theme.dust) {
      const geo = new THREE.BufferGeometry();
      const n = 60;
      const pos = new Float32Array(n * 3);
      const rnd = mulberry32(d.seed);
      for (let i = 0; i < n; i++) {
        pos[i * 3] = d.x + (rnd() - 0.5) * 5;
        pos[i * 3 + 1] = d.y + rnd() * 2.2;
        pos[i * 3 + 2] = d.z + (rnd() - 0.5) * 5;
      }
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({ color: 0xbfc8cc, size: 0.045, transparent: true, opacity: 0.5, depthWrite: false });
      const pts = new THREE.Points(geo, mat);
      pts.userData.seed = d.seed;
      this.group.add(pts);
      this.dust.push(pts);
      this.disposables.push({ geo, mat });
    }
  }

  private buildSky(): void {
    // A single unlit dome keeps the horizon distinct from the silhouettes below.
    const dome = new THREE.SphereGeometry(195, 40, 24);
    const horizon = new THREE.Color(this.map.id === "drivein" ? 0x55425a : 0x30475d);
    const zenith = new THREE.Color(0x060917);
    const colors = [];
    const vertices = dome.getAttribute("position");
    for (let i = 0; i < vertices.count; i++) {
      const height = Math.max(0, vertices.getY(i) / 195);
      const color = horizon.clone().lerp(zenith, 1 - Math.exp(-5 * height));
      colors.push(color.r, color.g, color.b);
    }
    dome.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    const sky = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false });
    const backdrop = new THREE.Mesh(dome, sky);
    backdrop.renderOrder = -10;
    this.group.add(backdrop);
    this.disposables.push({ geo: dome, mat: sky });
    const starGeo = new THREE.BufferGeometry();
    const positions: number[] = [];
    const rnd = mulberry32(0x5151a);
    for (let i = 0; i < 420; i++) {
      const theta = rnd() * Math.PI * 2;
      const phi = Math.acos(rnd() * 0.9);
      const r = 160;
      positions.push(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi) + 10, r * Math.sin(phi) * Math.sin(theta));
    }
    starGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xbfd0e8, fog: false, size: 0.39, sizeAttenuation: true }));
    this.group.add(stars);
    this.disposables.push({ geo: starGeo, mat: stars.material as THREE.Material });
    const moon = new THREE.Mesh(new THREE.SphereGeometry(4, 12, 12), this.basic(0xdfe8f5));
    moon.position.set(60, 70, -110);
    moon.material.fog = false;
    this.group.add(moon);
    this.disposables.push({ geo: moon.geometry });
    const haloMap = this.tex.decal(128, (ctx) => {
      const glow = ctx.createRadialGradient(64, 64, 5, 64, 64, 64);
      glow.addColorStop(0, "rgba(179,213,255,0.38)");
      glow.addColorStop(0.35, "rgba(137,180,230,0.09)");
      glow.addColorStop(1, "rgba(102,153,232,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, 128, 128);
    });
    const haloMat = new THREE.SpriteMaterial({ map: haloMap, fog: false, depthWrite: false, blending: THREE.AdditiveBlending });
    const halo = new THREE.Sprite(haloMat);
    halo.position.copy(moon.position);
    halo.scale.setScalar(49);
    this.group.add(halo);
    this.disposables.push({ tex: haloMap, mat: haloMat });
  }

  // ------------------------------------------------------------------ storm
  private buildStorm(): void {
    // The flash light joins the scene up-front (intensity 0) so the first
    // storm mission never pays a shader recompile mid-mission.
    this.stormLight = new THREE.HemisphereLight(0xe8f1ff, 0x10141b, 0);
    this.group.add(this.stormLight);
  }

  /** STORM CELL switch. Storm + blackout coexist on purpose: the blackout
   *  kills the lot's man-made lights, while the sky stays allowed to flash —
   *  distant lightning is the one thing out there nobody can switch off. */
  setStorm(on: boolean): void {
    if (on === this.stormOn) return;
    this.stormOn = on;
    if (on) {
      this.stormFlashAt = -1; // schedule the first flash on the next update
    } else {
      if (this.stormLight) this.stormLight.intensity = 0;
      this.stormFramesLeft = 0;
    }
  }

  /** Accessibility toggle for the lightning strobe (engine settings). */
  setReduceFlash(on: boolean): void {
    this.reduceFlash = on;
    if (!on && this.stormLight) this.stormLight.intensity = 0;
  }

  setBlackout(on: boolean): void {
    if (this.blackout === on) return;
    this.blackout = on;
    for (const pool of this.poweredPools) pool.visible = !on;
    this.signMaterial?.color.setScalar(on ? 0.18 : 1);
  }

  // ------------------------------------------------------------------ update
  update(dt: number, t: number): void {
    // door swing
    for (const dv of this.doorViews) {
      const target = dv.group.userData.targetRot as number ?? dv.group.rotation.y;
      dv.group.rotation.y += (target - dv.group.rotation.y) * Math.min(1, 10 * dt);
    }
    this.animateHideDoors(dt);
    // flicker styles: 0 steady, 1 buzz, 2 failing, 3 pulse
    for (const f of this.flickers) {
      let k = 1;
      if (f.style === 1) {
        k = 0.94 + 0.06 * Math.sin(t * 47 + f.seed) * Math.sin(t * 13);
      } else if (f.style === 2) {
        const gate = Math.sin(t * 0.7 + f.seed) + Math.sin(t * 2.3 + f.seed * 2);
        const on = gate > -0.4 ? 1 : 0.06;
        k = on * (0.88 + 0.12 * Math.sin(t * 61 + f.seed));
      } else if (f.style === 3) {
        k = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(t * 1.7 + f.seed));
      }
      f.light.intensity = f.base * k;
      if (f.mat && f.color) f.mat.color.copy(f.color).multiplyScalar(this.blackout ? 0.12 : 0.35 + 0.65 * k);
    }
    // ceiling fan
    if (this.fan) this.fan.rotation.y += dt * 1.6;
    // storm lean sway on the sign
    if (this.signGroup) {
      this.signGroup.rotation.z = 0.015 + Math.sin(t * 0.55) * 0.008 + Math.sin(t * 1.9) * 0.003;
    }
    // dust drift
    for (const pts of this.dust) {
      pts.rotation.y = t * 0.02;
      (pts.material as THREE.PointsMaterial).opacity = 0.35 + 0.2 * Math.sin(t * 0.8 + Number(pts.userData.seed));
    }
    // storm lightning: cold sky flash, 8-25 s apart, 2-4 frame spike
    if (this.stormOn && this.stormLight) {
      if (this.reduceFlash) {
        // soft mode: a calm, steady sky glow — no strobe, thunder still fires
        this.stormLight.intensity = STORM_FLASH_PEAK * 0.18;
        this.stormFramesLeft = 0;
        if (this.stormFlashAt < 0 || t >= this.stormFlashAt) {
          this.stormFlashAt = t + STORM_FLASH_GAP_MIN + Math.random() * (STORM_FLASH_GAP_MAX - STORM_FLASH_GAP_MIN);
          this.onFlash?.();
        }
      } else if (this.stormFlashAt < 0) {
        this.stormFlashAt = t + STORM_FLASH_GAP_MIN + Math.random() * (STORM_FLASH_GAP_MAX - STORM_FLASH_GAP_MIN);
      } else if (this.stormFramesLeft > 0) {
        // each spike frame re-jitters so the flash stutters like real sky light
        this.stormFramesLeft--;
        this.stormLight.intensity = this.stormFramesLeft > 0 ? STORM_FLASH_PEAK * (0.55 + Math.random() * 0.45) : 0;
      } else if (t >= this.stormFlashAt) {
        this.stormFlashAt = t + STORM_FLASH_GAP_MIN + Math.random() * (STORM_FLASH_GAP_MAX - STORM_FLASH_GAP_MIN);
        this.stormFramesLeft = 2 + Math.floor(Math.random() * 3);
        this.stormLight.intensity = STORM_FLASH_PEAK * (0.55 + Math.random() * 0.45);
        this.onFlash?.(); // the audio layer schedules the delayed thunder from here
      }
    }
  }

  /**
   * Cheap light culling with a hard budget. Every visible point light costs
   * per-fragment work on every lit surface, and the lot carries ~30 of them
   * (lamps, porches, interior tubes, floods). Each frame the nearest
   * LIGHT_BUDGET non-essential lights to the camera stay on and the rest are
   * switched off — so the shader's light count stays constant (no program
   * churn) and far-away fixtures stop costing anything. Essential lights
   * (gate lamps, emergency circuits) are never culled; blackout kills every
   * non-essential light outright.
   */
  cullLights(cam: THREE.Vector3): void {
    if (this.blackout) {
      for (const m of this.managed) if (!m.essential) m.light.visible = false;
      return;
    }
    const pool: { m: ManagedLight; d: number }[] = [];
    for (const m of this.managed) {
      if (m.essential) {
        m.light.visible = true;
        continue;
      }
      const p = m.light.position;
      pool.push({ m, d: (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 });
    }
    pool.sort((a, b) => a.d - b.d);
    for (let i = 0; i < pool.length; i++) pool[i]!.m.light.visible = i < this.lightBudget;
  }

  /**
   * Quality tiers: low = dust motes off + flicker flattened to steady + a
   * smaller light budget. medium/high = full dressing; they differ only in
   * renderer pixel ratio, which the engine owns (Engine.applyQuality).
   */
  setQuality(q: "low" | "medium" | "high"): void {
    this.lowQuality = q === "low";
    this.lightBudget = this.lowQuality ? LIGHT_BUDGET_LOW : LIGHT_BUDGET_FULL;
    for (const pts of this.dust) pts.visible = !this.lowQuality;
    for (const f of this.flickers) {
      if (this.lowQuality) {
        if (f.style0 === undefined) f.style0 = f.style;
        f.style = 0;
        f.light.intensity = f.base;
      } else if (f.style0 !== undefined) {
        f.style = f.style0; // tier raised again: bring the flicker back
        delete f.style0;
      }
    }
  }

  setGateOpen(open: boolean): void {
    const gx = this.map.gate.x;
    this.gateGroup.userData.targetX = open ? gx - 8.4 : gx + 0.4;
  }

  applyGate(dt: number): void {
    const target = this.gateGroup.userData.targetX as number | undefined ?? this.map.gate.x + 0.4;
    this.gateGroup.position.x += (target - this.gateGroup.position.x) * Math.min(1, 2.2 * dt);
  }

  /** free everything this instance built. The shared texture kit is borrowed,
   *  not owned — it survives so the van and cart keep their materials. */
  dispose(): void {
    for (const d of this.disposables) {
      d.geo?.dispose();
      d.mat?.dispose();
      if (d.tex && !this.kit.has(d.tex)) d.tex.dispose();
    }
    this.disposables = [];
    this.group.clear();
  }
}
