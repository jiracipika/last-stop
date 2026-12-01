// Map data for every recovery site. All geometry is axis-aligned; walls are
// defined as center-lines with door gaps, then expanded into collision boxes +
// render rectangles.
//
// Orientation: +X east, +Z south, north is -Z. Every site shares one lot
// envelope (x -34..34, z -26..26 inside the fence, the old road running west
// from the gate at x -34) so the drive-in course, the escape road and the
// movement bounds stay site-independent. What changes per site: buildings,
// props, nav graph, loot, hide spots and the client-side dressing theme.
//
// The Pale Lantern motel is the default site and keeps its historical
// module-level exports (WALLS, DOORS, NAV_NODES, ...) as aliases, so tests and
// older call sites read unchanged.

import type { AABB } from "./math.js";
import { DRIVEIN } from "./map-drivein.js";

export const WALL_T = 0.3; // wall thickness

export type WallKind = "wall" | "fence" | "rail" | "gate" | "screen";

export interface WallDef {
  axis: "x" | "z"; // direction the wall runs along
  at: number; // the fixed coordinate (z for axis x, x for axis z)
  from: number;
  to: number;
  h: number;
  kind: WallKind;
  gaps?: { c: number; w: number }[]; // door/window openings (center + width along the run axis)
}

export interface DoorDef {
  id: string;
  axis: "x" | "z";
  cx: number;
  cz: number;
  w: number;
  startOpen: boolean;
  /** Hang the leaf at the positive end of its wall opening. */
  reverseHinge?: boolean;
}

export interface NavNode {
  id: string;
  x: number;
  z: number;
}

export interface RoomDef {
  id: string;
  label: string;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** client floor finish; the default picks by room index */
  floor?: "carpet" | "vinyl" | "concrete" | "garage";
}

export interface PropDef {
  kind: string;
  x: number;
  z: number;
  w: number;
  d: number;
  rot?: number; // visual only; collider stays axis-aligned
}

/** Junker hiding spots: stand point to climb in, snap point while hidden. */
export interface HideSpot {
  id: string;
  kind: "car" | "trunk";
  standX: number;
  standZ: number;
  x: number; // authoritative position while hidden (inside the collider)
  z: number;
  doorX: number; // client door hinge
  doorZ: number;
  doorYaw: number;
  // trunk-lid visuals (world3d defaults fit the sedan trunk; bigger tubs
  // like the dumpster override these so the lid actually covers the top)
  lidW?: number;
  lidD?: number;
  lidY?: number;
  /** body paint; defaults to the junker teal for "carA", primer otherwise */
  paint?: "teal" | "primer";
}

export interface SpawnPoint {
  x: number;
  z: number;
  tag: string;
}

// ---------------------------------------------------------------------------
// Client dressing theme (render-only; the server never reads it)
// ---------------------------------------------------------------------------
export interface RoofSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  y: number;
  h: number;
}
export interface WindowSpec {
  x: number;
  z: number;
  /** wall the glass sits on: "x" = runs along x (faces +/-z) */
  axis: "x" | "z";
  face: 1 | -1; // which side of the wall center-line the glass sits on
  y?: number;
  w?: number;
  h?: number;
}
export interface PlateSpec {
  text: string;
  x: number;
  y: number;
  z: number;
  w?: number;
  h?: number;
  /** "number" = cream room-number plate, "plate" = teal room sign */
  style?: "number" | "plate";
  /** decal yaw; 0 faces +z (south), PI faces north */
  rotY?: number;
}
export interface LightSpec {
  x: number;
  y: number;
  z: number;
  intensity: number;
  color: number;
  style: 0 | 1 | 2 | 3; // steady | buzz | failing | pulse
  /** never culled, survives blackout */
  essential?: boolean;
  /** "tube" = fluorescent casing + tube mesh, "bulb" = bare bulb, "none" = light only */
  fixture?: "tube" | "bulb" | "none";
  len?: number;
  seed?: number;
}
export interface PoolSpec {
  color: string;
  radius: number;
  x: number;
  z: number;
  alpha?: number;
}
export interface StallSpec {
  x: number;
  z: number;
}
export interface PuddleSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  rot: number;
}
export interface Theme {
  /** lot lamp heads + ground pools */
  lampColor: number;
  lampGlow: string;
  /** clear color / fog tint of the night sky */
  sky: number;
  /** extra lot fill so the field between the lamps reads at night */
  hemi: number;
  roofs: RoofSpec[];
  awning?: { x: number; z: number; w: number; d: number; y: number; posts: number[] };
  windows: WindowSpec[];
  plates: PlateSpec[];
  porches: { x: number; z: number; works: boolean }[];
  lights: LightSpec[];
  pools: PoolSpec[];
  stalls: StallSpec[];
  puddles: PuddleSpec[];
  oil: { x: number; z: number; s: number }[];
  /** dust motes drifting in a lit interior */
  dust: { x: number; y: number; z: number; seed: number }[];
  /** cosmetic (non-colliding) clutter */
  cones: [number, number, number][];
  junk: [number, number][];
  speakers?: { x: number; z: number }[];
  /** gravel / dirt patches laid over the lot slab */
  gravel?: { x: number; z: number; w: number; d: number }[];
}

// ---------------------------------------------------------------------------
// Site definition
// ---------------------------------------------------------------------------
export interface MapInput {
  id: string;
  /** player-facing site name ("Pale Lantern Motel") */
  name: string;
  /** short name used on forms ("PALE LANTERN") */
  short: string;
  doc: string;
  tagline: string;
  bounds: { x0: number; z0: number; x1: number; z1: number };
  gate: { x: number; z0: number; z1: number; w: number; h: number };
  road: { x0: number; x1: number; z0: number; z1: number };
  finishX: number;
  rooms: RoomDef[];
  walls: WallDef[];
  doors: DoorDef[];
  props: PropDef[];
  navNodes: NavNode[];
  navEdges: [string, string][];
  patrolRoutes: string[][];
  playerSpawns: { x: number; z: number; yaw: number }[];
  vanStart: { x: number; z: number; yaw: number };
  course: {
    START: { x: number; z: number; yaw: number };
    STAGES: { x: number; z: number; r: number }[];
    PARK: { x: number; z: number; r: number };
    STALL_S: number;
  };
  cartStart: { x: number; z: number; yaw: number };
  lootSpawns: SpawnPoint[];
  partSpawns: SpawnPoint[];
  lamps: { x: number; z: number }[];
  hideSpots: HideSpot[];
  /** briefing-sheet lines under "IF THE NIGHT GOES WRONG" */
  briefHints: string[];
  theme: Theme;
}

export interface WallBox {
  aabb: AABB;
  h: number;
  kind: WallKind;
}

export interface MapDef extends MapInput {
  wallBoxes: WallBox[];
  propAabbs: AABB[];
  staticColliders: AABB[];
  losBlockers: AABB[];
  navIndex: Map<string, number>;
  navAdj: number[][];
}

/** Expand wall center-lines with gaps into solid boxes. */
export function expandWalls(walls: WallDef[]): WallBox[] {
  const out: WallBox[] = [];
  for (const w of walls) {
    const sorted = [...(w.gaps ?? [])].sort((a, b) => a.c - b.c);
    let cur = w.from;
    for (const g of sorted) {
      const segEnd = g.c - g.w / 2;
      if (segEnd > cur) pushSeg(w, cur, segEnd);
      cur = g.c + g.w / 2;
    }
    if (w.to > cur) pushSeg(w, cur, w.to);
  }
  function pushSeg(w: WallDef, a: number, b: number) {
    const t = WALL_T;
    const box: AABB =
      w.axis === "x"
        ? { x0: a, x1: b, z0: w.at - t / 2, z1: w.at + t / 2 }
        : { x0: w.at - t / 2, x1: w.at + t / 2, z0: a, z1: b };
    out.push({ aabb: box, h: w.h, kind: w.kind });
  }
  return out;
}

export function propAabbsOf(props: PropDef[]): AABB[] {
  return props.map((p) => ({ x0: p.x - p.w / 2, x1: p.x + p.w / 2, z0: p.z - p.d / 2, z1: p.z + p.d / 2 }));
}

/** Compile a site definition into its derived lookup tables. */
export function buildMap(m: MapInput): MapDef {
  const wallBoxes = expandWalls(m.walls);
  const propAabbs = propAabbsOf(m.props);
  const navIndex = new Map(m.navNodes.map((n, i) => [n.id, i]));
  const adj: number[][] = m.navNodes.map(() => []);
  for (const [a, b] of m.navEdges) {
    const ia = navIndex.get(a);
    const ib = navIndex.get(b);
    if (ia === undefined || ib === undefined) throw new Error(`bad nav edge ${a}-${b}`);
    adj[ia]!.push(ib);
    adj[ib]!.push(ia);
  }
  return {
    ...m,
    wallBoxes,
    propAabbs,
    staticColliders: [...wallBoxes.map((w) => w.aabb), ...propAabbs],
    losBlockers: wallBoxes.filter((w) => w.h >= 2 && w.kind !== "fence" && w.kind !== "rail").map((w) => w.aabb),
    navIndex,
    navAdj: adj,
  };
}

// ---------------------------------------------------------------------------
// Perimeter fence + gate + escape road (shared by every site)
// ---------------------------------------------------------------------------
export const LOT = {
  BOUNDS: { x0: -34, z0: -26, x1: 34, z1: 26 },
  GATE: { x: -34, z0: 6.4, z1: 15.6, w: 9.2, h: 3.4 },
  ROAD: { x0: -70, x1: -34, z0: 6, z1: 16 },
  FINISH_X: -56,
} as const;

function perimeterWalls(): WallDef[] {
  const { BOUNDS, GATE, ROAD } = LOT;
  return [
    { axis: "x", at: BOUNDS.z0, from: BOUNDS.x0, to: BOUNDS.x1, h: 2, kind: "fence" },
    { axis: "x", at: BOUNDS.z1, from: BOUNDS.x0, to: BOUNDS.x1, h: 2, kind: "fence" },
    { axis: "z", at: BOUNDS.x1, from: BOUNDS.z0, to: BOUNDS.z1, h: 2, kind: "fence" },
    { axis: "z", at: BOUNDS.x0, from: BOUNDS.z0, to: GATE.z0, h: 2, kind: "fence" },
    { axis: "z", at: BOUNDS.x0, from: GATE.z1, to: BOUNDS.z1, h: 2, kind: "fence" },
    // Escape road fences
    { axis: "x", at: ROAD.z0, from: ROAD.x0, to: -34, h: 2, kind: "fence" },
    { axis: "x", at: ROAD.z1, from: ROAD.x0, to: -34, h: 2, kind: "fence" },
    { axis: "z", at: ROAD.x0, from: ROAD.z0, to: ROAD.z1, h: 2, kind: "fence" },
  ];
}

// ---------------------------------------------------------------------------
// SITE 1 — Pale Lantern motel + repair garage lot
// Motel: front rooms z[-15,-8], corridor z[-18,-15], back rooms z[-24,-18]
// Garage: x[16,30] z[-20,-4]
// ---------------------------------------------------------------------------
const DW = 1.2; // standard door width

const MOTEL_ROOMS: RoomDef[] = [
  { id: "R1", label: "Room 1", x0: -22, z0: -15, x1: -15, z1: -8 },
  { id: "R2", label: "Room 2", x0: -15, z0: -15, x1: -8, z1: -8 },
  { id: "R3", label: "Room 3", x0: -8, z0: -15, x1: -1, z1: -8 },
  { id: "R4", label: "Room 4", x0: -1, z0: -15, x1: 5, z1: -8 },
  { id: "ENTRY", label: "Entry Hall", x0: 5, z0: -15, x1: 10, z1: -8 },
  { id: "LAU", label: "Laundry", x0: -22, z0: -24, x1: -14, z1: -18 },
  { id: "MAI", label: "Maintenance", x0: -14, z0: -24, x1: -6, z1: -18 },
  { id: "BOI", label: "Boiler", x0: -6, z0: -24, x1: 2, z1: -18 },
  { id: "STO", label: "Storage", x0: 2, z0: -24, x1: 10, z1: -18 },
  { id: "GAR", label: "Garage", x0: 16, z0: -20, x1: 30, z1: -4, floor: "garage" },
  { id: "COR", label: "Corridor", x0: -22, z0: -18, x1: 10, z1: -15, floor: "vinyl" },
];

const MOTEL_WALLS: WallDef[] = [
  ...perimeterWalls(),
  // Motel shell
  { axis: "z", at: -22, from: -24, to: -8, h: 3.2, kind: "wall", gaps: [{ c: -16.5, w: DW }] },
  { axis: "z", at: 10, from: -24, to: -8, h: 3.2, kind: "wall", gaps: [{ c: -16.5, w: 2.4 }] },
  { axis: "x", at: -24, from: -22, to: 10, h: 3.2, kind: "wall" },
  {
    axis: "x", at: -8, from: -22, to: 10, h: 3.2, kind: "wall",
    gaps: [{ c: -18.5, w: DW }, { c: -11.5, w: DW }, { c: -4.5, w: DW }, { c: 2, w: DW }, { c: 7.5, w: DW }],
  },
  // Front room dividers
  { axis: "z", at: -15, from: -15, to: -8, h: 3.2, kind: "wall" },
  { axis: "z", at: -8, from: -15, to: -8, h: 3.2, kind: "wall" },
  { axis: "z", at: -1, from: -15, to: -8, h: 3.2, kind: "wall" },
  { axis: "z", at: 5, from: -15, to: -8, h: 3.2, kind: "wall" },
  // Corridor south wall (front rooms' back doors + entry arch)
  {
    axis: "x", at: -15, from: -22, to: 10, h: 3.2, kind: "wall",
    gaps: [{ c: -18.5, w: DW }, { c: -11.5, w: DW }, { c: -4.5, w: DW }, { c: 2, w: DW }, { c: 7.5, w: 2.4 }],
  },
  // Corridor north wall (back rooms' doors)
  {
    axis: "x", at: -18, from: -22, to: 10, h: 3.2, kind: "wall",
    gaps: [{ c: -18, w: DW }, { c: -10, w: DW }, { c: -2, w: DW }, { c: 6, w: DW }],
  },
  // Back room dividers
  { axis: "z", at: -14, from: -24, to: -18, h: 3.2, kind: "wall" },
  { axis: "z", at: -6, from: -24, to: -18, h: 3.2, kind: "wall" },
  { axis: "z", at: 2, from: -24, to: -18, h: 3.2, kind: "wall" },

  // Garage shell
  { axis: "x", at: -4, from: 16, to: 30, h: 4, kind: "wall", gaps: [{ c: 23, w: 8 }] },
  { axis: "x", at: -20, from: 16, to: 30, h: 4, kind: "wall" },
  { axis: "z", at: 16, from: -20, to: -4, h: 4, kind: "wall", gaps: [{ c: -16.5, w: DW }] },
  { axis: "z", at: 30, from: -20, to: -4, h: 4, kind: "wall" },

  // Walkway rail with stair gaps
  {
    axis: "x", at: -5, from: -22, to: 10, h: 1, kind: "rail",
    gaps: [{ c: -18.5, w: 2 }, { c: -4.5, w: 2 }, { c: 7.5, w: 2 }],
  },
];

const MOTEL_DOORS: DoorDef[] = [
  // Front row room doors (face the walkway)
  { id: "d_r1", axis: "x", cx: -18.5, cz: -8, w: DW, startOpen: false },
  { id: "d_r2", reverseHinge: true, axis: "x", cx: -11.5, cz: -8, w: DW, startOpen: false },
  { id: "d_r3", axis: "x", cx: -4.5, cz: -8, w: DW, startOpen: false },
  { id: "d_r4", reverseHinge: true, axis: "x", cx: 2, cz: -8, w: DW, startOpen: false },
  { id: "d_entry", axis: "x", cx: 7.5, cz: -8, w: DW, startOpen: true },
  // Front rooms' back doors into the corridor
  { id: "b_r1", axis: "x", cx: -18.5, cz: -15, w: DW, startOpen: false },
  { id: "b_r2", axis: "x", cx: -11.5, cz: -15, w: DW, startOpen: false },
  { id: "b_r3", axis: "x", cx: -4.5, cz: -15, w: DW, startOpen: false },
  { id: "b_r4", axis: "x", cx: 2, cz: -15, w: DW, startOpen: false },
  // Back rooms' doors
  { id: "b_lau", axis: "x", cx: -18, cz: -18, w: DW, startOpen: false },
  { id: "b_mai", axis: "x", cx: -10, cz: -18, w: DW, startOpen: false },
  { id: "b_boi", axis: "x", cx: -2, cz: -18, w: DW, startOpen: false },
  { id: "b_sto", axis: "x", cx: 6, cz: -18, w: DW, startOpen: false },
  // West exit + garage side door
  { id: "d_west", axis: "z", cx: -22, cz: -16.5, w: DW, startOpen: false },
  { id: "d_gar", axis: "z", cx: 16, cz: -16.5, w: DW, startOpen: false },
];

export function doorAabb(d: DoorDef): AABB {
  const t = WALL_T;
  if (d.axis === "x") {
    return { x0: d.cx - d.w / 2, x1: d.cx + d.w / 2, z0: d.cz - t / 2, z1: d.cz + t / 2 };
  }
  return { x0: d.cx - t / 2, x1: d.cx + t / 2, z0: d.cz - d.w / 2, z1: d.cz + d.w / 2 };
}

const MOTEL_PROPS: PropDef[] = [
  { kind: "vending", x: -8, z: -7.4, w: 1.3, d: 0.9 },
  { kind: "vending", x: 4.5, z: -7.4, w: 1.3, d: 0.9 },
  { kind: "car", x: -9, z: 0, w: 4.4, d: 1.9, rot: 0.2 },
  { kind: "car", x: 24, z: 22, w: 4.4, d: 1.9, rot: -0.35 },
  { kind: "dumpster", x: 13, z: -20, w: 2.2, d: 1.3 },
  { kind: "dumpster", x: 32.4, z: -2.6, w: 2.2, d: 1.3 },
  { kind: "boilerTank", x: -3, z: -22.6, w: 2.4, d: 2.4 },
  { kind: "workbench", x: 23, z: -19.2, w: 4.2, d: 1 },
  { kind: "shelf", x: 16.9, z: -10, w: 1, d: 5 },
  { kind: "shelf", x: 29.1, z: -10, w: 1, d: 5 },
  { kind: "sign", x: -13, z: -2.5, w: 1.1, d: 1.1 },
  { kind: "washer", x: -21.2, z: -21, w: 1.6, d: 3 },
  { kind: "tires", x: 27.8, z: -18.9, w: 1.6, d: 1.6 },
  // Gas-station corner (south-west): kiosk shed + pump island. The crew stops
  // here on the way in — the lobby shop UI is themed on it, and the golf cart
  // parks by the pumps.
  { kind: "kiosk", x: -30.2, z: 21.8, w: 3.2, d: 2.4 },
  { kind: "pumps", x: -26.6, z: 18.4, w: 1.0, d: 3.4 },
];

// ---------------------------------------------------------------------------
// Navigation graph (used by The Caretaker + bot tests)
// ---------------------------------------------------------------------------
const MOTEL_NAV: NavNode[] = [
  { id: "L1", x: -12, z: 10 }, { id: "L2", x: 0, z: 8 }, { id: "L3", x: 12, z: 10 },
  { id: "L4", x: -12, z: 20 }, { id: "L5", x: 0, z: 20 }, { id: "L6", x: 12, z: 20 },
  { id: "L7", x: 0, z: 3 }, { id: "L8", x: -20, z: 4 }, { id: "L9", x: 20, z: 4 },
  { id: "LW", x: -24, z: 7 }, { id: "GT", x: -30, z: 11 },
  { id: "Y1", x: -8, z: -1.5 }, { id: "Y2", x: -14, z: -1.5 }, { id: "Y3", x: 4, z: -1.5 }, { id: "Y4", x: -20, z: -1.5 },
  { id: "S1", x: -18.5, z: -4.5 }, { id: "S3", x: -4.5, z: -4.5 }, { id: "S5", x: 7.5, z: -4.5 },
  { id: "W1", x: -18.5, z: -6.5 }, { id: "W2", x: -11.5, z: -6.5 }, { id: "W3", x: -4.5, z: -6.5 },
  { id: "W4", x: 2, z: -6.5 }, { id: "W5", x: 7.5, z: -6.5 },
  { id: "R1n", x: -18.5, z: -11.5 }, { id: "R2n", x: -11.5, z: -11.5 }, { id: "R3n", x: -4.5, z: -11.5 },
  { id: "R4n", x: 2, z: -11.5 }, { id: "ENn", x: 7.5, z: -11.5 },
  { id: "C1", x: -18.5, z: -16.5 }, { id: "C2", x: -11.5, z: -16.5 }, { id: "C3", x: -4.5, z: -16.5 },
  { id: "C4", x: 2, z: -16.5 }, { id: "C5", x: 7.5, z: -16.5 },
  { id: "CB1", x: -18, z: -16.5 }, { id: "CB2", x: -10, z: -16.5 }, { id: "CB3", x: -2, z: -16.5 }, { id: "CB4", x: 6, z: -16.5 },
  { id: "LAUn", x: -18, z: -21 }, { id: "MAIn", x: -10, z: -21 }, { id: "BOIn", x: -2, z: -20.6 }, { id: "STOn", x: 6, z: -21 },
  { id: "WY1", x: -26, z: -16.5 }, { id: "WY2", x: -26, z: -8 }, { id: "WY3", x: -26, z: -1 },
  { id: "GA", x: 23, z: -12 }, { id: "GB", x: 23, z: -6 }, { id: "GC", x: 19, z: -18 },
  { id: "GI", x: 18, z: -16.5 }, { id: "GY", x: 23, z: -1.5 },
  { id: "GL", x: 13, z: -16.5 },
  { id: "EA", x: 32, z: -6 }, { id: "EA2", x: 32, z: -17 }, { id: "ES", x: 28, z: -1.5 },
];

const MOTEL_NAV_EDGES: [string, string][] = [
  // lot grid
  ["L1", "L2"], ["L2", "L3"], ["L4", "L5"], ["L5", "L6"],
  ["L1", "L4"], ["L2", "L5"], ["L3", "L6"], ["L7", "L2"], ["L7", "L3"],
  ["L7", "L8"], ["L8", "L1"], ["L9", "L3"], ["LW", "L4"], ["LW", "L8"], ["LW", "GT"],
  // front yard
  ["Y1", "Y2"], ["Y1", "Y3"], ["Y2", "Y4"], ["Y1", "L7"], ["Y3", "L7"], ["Y4", "L8"], ["Y3", "ES"],
  // stairs -> walkway
  ["Y2", "S1"], ["Y1", "S3"], ["Y3", "S5"], ["S1", "W1"], ["S3", "W3"], ["S5", "W5"],
  // walkway chain + room doors
  ["W1", "W2"], ["W2", "W3"], ["W3", "W4"], ["W4", "W5"],
  ["W1", "R1n"], ["W2", "R2n"], ["W3", "R3n"], ["W4", "R4n"], ["W5", "ENn"],
  // back doors + entry arch
  ["R1n", "C1"], ["R2n", "C2"], ["R3n", "C3"], ["R4n", "C4"], ["ENn", "C5"],
  // corridor chain
  ["C1", "CB1"], ["CB1", "C2"], ["C2", "CB2"], ["CB2", "C3"], ["C3", "CB3"], ["CB3", "C4"], ["C4", "CB4"], ["CB4", "C5"],
  // back rooms
  ["CB1", "LAUn"], ["CB2", "MAIn"], ["CB3", "BOIn"], ["CB4", "STOn"],
  // west yard
  ["C1", "WY1"], ["WY1", "WY2"], ["WY2", "WY3"], ["WY3", "Y4"], ["WY3", "L8"],
  // garage link
  ["C5", "GL"], ["GL", "GI"], ["GI", "GA"], ["GA", "GB"], ["GA", "GC"],
  ["GB", "GY"], ["GY", "L9"], ["GY", "ES"],
  // east alley
  ["EA", "EA2"], ["EA", "ES"],
];

const MOTEL_PATROL: string[][] = [
  ["W1", "W2", "W3", "W4", "W5", "ENn", "C5", "CB4", "C4", "CB3", "C3", "CB2", "C2", "CB1", "C1"],
  ["CB1", "LAUn", "CB2", "MAIn", "CB3", "BOIn", "CB4", "STOn"],
  ["C5", "GL", "GI", "GA", "GB", "GY", "GB", "GA", "GC", "GA", "GI", "GL"],
  ["L8", "LW", "GT", "LW", "L4", "L5", "L6", "L9", "L3", "L2", "L1"],
  ["L2", "L7", "Y1", "Y2", "Y3", "L7", "L3", "L9", "GY", "GB", "GA"],
  // east alley out-and-back (ES/EA/EA2 uncovered by the routes above)
  ["GY", "ES", "EA", "EA2", "EA", "ES"],
];

// ---------------------------------------------------------------------------
// Spawns + drive-in course (shared: every site parks the van at the same ring)
// ---------------------------------------------------------------------------
export const PLAYER_SPAWNS = [
  { x: -0.6, z: 9.6, yaw: Math.PI },
  { x: 4.2, z: 10.2, yaw: Math.PI },
  { x: -3, z: 11.5, yaw: Math.PI },
  { x: 4.2, z: 14.5, yaw: Math.PI },
];

export const VAN_START = { x: 2, z: 13.5, yaw: Math.PI }; // facing north (-Z)

// The shift opens with the whole crew already in the van on the old road, one
// random driver threading three checkpoint gates east into the lot and parking
// at the usual spot. ~70 m of road ≈ 20 s at van pace. The driver at completion
// becomes the EXIT DRIVER for the escape phase.
export const COURSE = {
  START: { x: -66, z: 11, yaw: Math.PI / 2 }, // on the road, facing the gate
  STAGES: [
    { x: -58, z: 11, r: 4.2 },
    { x: -46, z: 11, r: 4.2 },
    { x: LOT.GATE.x, z: 11, r: 4.6 }, // through the lot gate itself
  ],
  // threading the last gate clears stage 3; the course completes when the van
  // reaches the usual parking spot (radius covers a lazy final approach)
  PARK: { x: VAN_START.x, z: VAN_START.z, r: 3.4 },
  /** no checkpoint progress for this long -> the van brings itself in */
  STALL_S: 45,
} as const;

// The crew's golf cart parks by the gas-station pumps, facing east into the lot
export const CART_START = { x: -23.6, z: 19.6, yaw: Math.PI / 2 };

const MOTEL_LOOT: SpawnPoint[] = [
  { x: -20, z: -13.5, tag: "R1" }, { x: -16.8, z: -9.5, tag: "R1" },
  { x: -13, z: -13.5, tag: "R2" }, { x: -9.5, z: -9.8, tag: "R2" },
  { x: -6, z: -13.5, tag: "R3" }, { x: -2.8, z: -9.5, tag: "R3" },
  { x: 1, z: -13.5, tag: "R4" }, { x: 3.8, z: -9.5, tag: "R4" },
  { x: 8.8, z: -11.5, tag: "ENTRY" },
  { x: -19, z: -21.5, tag: "LAU" }, { x: -16, z: -23, tag: "LAU" },
  { x: -12, z: -21.5, tag: "MAI" }, { x: -8, z: -23, tag: "MAI" },
  { x: -5, z: -22.5, tag: "BOI" }, { x: 0.8, z: -19.5, tag: "BOI" },
  { x: 4, z: -21.5, tag: "STO" }, { x: 8, z: -23, tag: "STO" },
  { x: -6, z: -16.5, tag: "COR" }, { x: 4.5, z: -16.5, tag: "COR" },
  { x: 18.5, z: -7, tag: "GAR" }, { x: 27, z: -7, tag: "GAR" },
  { x: 19.5, z: -16, tag: "GAR" }, { x: 27.5, z: -14, tag: "GAR" },
  { x: -8.9, z: -6.2, tag: "WALK" }, { x: 4.6, z: -6.2, tag: "WALK" },
  { x: -9.2, z: 2.1, tag: "YARD" }, { x: 13.2, z: -18.8, tag: "YARD" },
  { x: 31.8, z: -7.5, tag: "ALLEY" }, { x: 32.2, z: -1.2, tag: "ALLEY" },
];

const MOTEL_PARTS: SpawnPoint[] = [
  { x: 23, z: -18.2, tag: "workbench" },
  { x: -8.5, z: -23.2, tag: "maintenance shelf" },
  { x: -1.1, z: -22.6, tag: "boiler room" },
];

const MOTEL_HIDE: HideSpot[] = [
  // Dead sedan in the front yard: climb in through the front door.
  { id: "carA", kind: "car", standX: -9.1, standZ: 1.9, x: -9, z: 0.15, doorX: -9.7, doorZ: 0.94, doorYaw: 0, paint: "teal" },
  // sedan by the south fence — fold yourself into the trunk
  { id: "carB", kind: "trunk", standX: 21.6, standZ: 23.4, x: 22.3, z: 22.5, doorX: 22.23, doorZ: 22.38, doorYaw: 0, lidW: 0.55, lidD: 0.57, lidY: 0.96, paint: "primer" },
  // dumpster in the motel/garage passage — climb in under the tip-up lid
  // (prop at 13,-20 w2.2 d1.3, axis-aligned; stand in the open passage south
  // of it, lid hinged on the rear/north top edge, yaw 0 covers the top)
  { id: "dump1", kind: "trunk", standX: 13, standZ: -18.5, x: 13, z: -20, doorX: 13, doorZ: -20.65, doorYaw: 0, lidW: 2.3, lidD: 1.4, lidY: 1.16 },
];

const MOTEL_STALLS: StallSpec[] = [
  { x: -8, z: 6 }, { x: 4, z: 6 }, { x: 16, z: 6 }, { x: -8, z: 17 }, { x: 4, z: 17 },
];

const MOTEL_THEME: Theme = {
  lampColor: 0xffc98a,
  lampGlow: "rgba(255,190,120,0.5)",
  sky: 0x101923,
  hemi: 0.5,
  roofs: [
    { x: -6, z: -16, w: 33, d: 18, y: 3.35, h: 0.35 },
    { x: 23, z: -12, w: 15.4, d: 17, y: 4.15, h: 0.4 },
  ],
  awning: { x: -6, z: -6.5, w: 32.6, d: 3.4, y: 3.05, posts: [-22, -14, -6, 2, 10] },
  windows: [-20, -13, -6, 0.5, 5].map((x) => ({ x, z: -7.8, axis: "x", face: 1 })),
  plates: [
    { text: "1", x: -19.4, y: 1.75, z: -7.83, style: "number" },
    { text: "2", x: -12.4, y: 1.75, z: -7.83, style: "number" },
    { text: "3", x: -5.4, y: 1.75, z: -7.83, style: "number" },
    { text: "4", x: 1.1, y: 1.75, z: -7.83, style: "number" },
    { text: "LAUNDRY", x: -19.25, y: 1.95, z: -17.83, style: "plate" },
    { text: "MAINT", x: -11.25, y: 1.95, z: -17.83, style: "plate" },
    { text: "BOILER", x: -3.25, y: 1.95, z: -17.83, style: "plate" },
    { text: "STORAGE", x: 4.75, y: 1.95, z: -17.83, style: "plate" },
  ],
  porches: [
    { x: -18.5, z: -7.72, works: true }, { x: -11.5, z: -7.72, works: false }, { x: -4.5, z: -7.72, works: true },
    { x: 2, z: -7.72, works: true }, { x: 7.5, z: -7.72, works: true },
  ],
  lights: [
    // reception: one steady cool tube + ceiling fan; cold light spills onto the walkway
    { x: 7.5, y: 2.98, z: -11.5, intensity: 14, color: 0xcfe0e8, style: 1, fixture: "tube", seed: 3 },
    // corridor: two tubes, the east one is failing hard
    { x: -8, y: 2.98, z: -16.5, intensity: 12, color: 0xbfd4dc, style: 1, fixture: "tube", seed: 4 },
    { x: 2, y: 2.98, z: -16.5, intensity: 12, color: 0xbfd4dc, style: 2, fixture: "tube", seed: 5 },
    // garage: two hanging tubes, one buzzes
    { x: 23, y: 3.7, z: -8, intensity: 13, color: 0xd8e2e6, style: 1, fixture: "tube", seed: 6, len: 1.8 },
    { x: 23, y: 3.7, z: -16, intensity: 13, color: 0xd8e2e6, style: 2, fixture: "tube", seed: 8, len: 1.8 },
    // laundry: one weak warm bulb
    { x: -18, y: 2.6, z: -21, intensity: 6, color: 0xe6ad61, style: 0, fixture: "none", seed: 9 },
    // Room 3 bedside lamp — one warm room among the dark ones
    { x: -2.1, y: 1.1, z: -14.2, intensity: 5, color: 0xe6ad61, style: 0, fixture: "none", seed: 10 },
    // passage bug-lamp on the garage wall — the only light near the dumpster
    // hide spot: it helps you find the lid and betrays you while you climb in
    { x: 15.4, y: 2.3, z: -19.5, intensity: 5.5, color: 0xe6ad61, style: 1, fixture: "bulb", seed: 13 },
    // maintenance stays red even in blackout — the emergency circuit
    { x: -10, y: 2.7, z: -21, intensity: 9, color: 0xb63d35, style: 3, fixture: "bulb", seed: 11, essential: true },
    // boiler ember
    { x: -3, y: 0.6, z: -22.6, intensity: 3.5, color: 0xa55235, style: 3, fixture: "none", seed: 12, essential: true },
    // facade floods over the walkway: they throw cool light across the front
    // yard so the junker sedan and the lot edge read at night
    { x: -11, y: 3.1, z: -7.5, intensity: 30, color: 0xcfe0e8, style: 1, fixture: "tube", len: 0.9, seed: 21 },
    { x: 0, y: 3.1, z: -7.5, intensity: 30, color: 0xcfe0e8, style: 0, fixture: "tube", len: 0.9, seed: 22 },
    // garage bay floods wash the east yard
    { x: 23, y: 3.6, z: -4.4, intensity: 26, color: 0xd8e2e6, style: 1, fixture: "tube", len: 1.4, seed: 23 },
  ],
  pools: [
    { color: "rgba(170,215,230,0.4)", radius: 2.4, x: 7.5, z: -6.8, alpha: 0.4 },
    { color: "rgba(230,173,97,0.35)", radius: 2.2, x: 14.6, z: -19.5, alpha: 0.45 },
    { color: "rgba(190,220,235,0.4)", radius: 5.5, x: -9, z: -1.5, alpha: 0.4 },
    { color: "rgba(190,220,235,0.4)", radius: 5.0, x: 23, z: -0.5, alpha: 0.4 },
  ],
  stalls: MOTEL_STALLS,
  puddles: [
    { x: -18.7, z: 3.3, w: 5.5, d: 2.6, rot: 0.4 }, { x: -10.6, z: 9.3, w: 4.6, d: 2.8, rot: 1.7 },
    { x: 2.6, z: 16.8, w: 3.9, d: 2.7, rot: 0.6 }, { x: 6.7, z: -4.6, w: 3.8, d: 2.6, rot: 2.3 },
    { x: 19.3, z: 2.6, w: 5.1, d: 3.0, rot: 0.4 }, { x: 24.4, z: -2.3, w: 4.6, d: 2.4, rot: 1.5 },
    { x: -25.3, z: 14.0, w: 6.4, d: 3.7, rot: 2.3 }, { x: -30.1, z: 10.9, w: 4.7, d: 2.4, rot: 1.4 },
    { x: 5.7, z: 7.5, w: 2.7, d: 1.9, rot: 0.9 },
  ],
  oil: [{ x: -9, z: 1.6, s: 3.2 }, { x: 13, z: -19, s: 2.6 }, { x: 23, z: -12, s: 4.2 }],
  dust: [{ x: 7.5, y: 0.8, z: -11.5, seed: 0xd057 }, { x: 23, y: 1.0, z: -16, seed: 0xd058 }],
  gravel: [{ x: -28, z: -8, w: 12, d: 26 }, { x: 32, z: -10, w: 6, d: 22 }],
  cones: [[-2.2, 3.4, 1.4], [1.4, 4.3, 2.2], [-11.5, 14.2, 0.6]],
  junk: [[-16, 9], [8, 18], [-24, 2], [26, 2], [12, -16.8]],
};

export const MOTEL: MapDef = buildMap({
  id: "motel",
  name: "Pale Lantern Motel",
  short: "PALE LANTERN",
  doc: "PALE LANTERN SITE",
  tagline: "Your recovery van is stranded at the Pale Lantern Motel. Haul enough salvage, fix the van, and get the crew out before the Caretaker catches you.",
  bounds: { ...LOT.BOUNDS },
  gate: { ...LOT.GATE },
  road: { ...LOT.ROAD },
  finishX: LOT.FINISH_X,
  rooms: MOTEL_ROOMS,
  walls: MOTEL_WALLS,
  doors: MOTEL_DOORS,
  props: MOTEL_PROPS,
  navNodes: MOTEL_NAV,
  navEdges: MOTEL_NAV_EDGES,
  patrolRoutes: MOTEL_PATROL,
  playerSpawns: PLAYER_SPAWNS,
  vanStart: VAN_START,
  course: { START: COURSE.START, STAGES: [...COURSE.STAGES], PARK: COURSE.PARK, STALL_S: COURSE.STALL_S },
  cartStart: CART_START,
  lootSpawns: MOTEL_LOOT,
  partSpawns: MOTEL_PARTS,
  lamps: [
    { x: -10, z: 8 }, { x: 14, z: 8 }, { x: -10, z: 20 }, { x: 14, z: 20 }, { x: 26, z: 16 },
  ],
  hideSpots: MOTEL_HIDE,
  briefHints: [
    "The junkers out front and the passage dumpster open if you need to disappear. (E)",
    "The van will not leave without the exit driver — downed, stabilize them; gone, carry the body home. (E)",
  ],
  theme: MOTEL_THEME,
});

// ---------------------------------------------------------------------------
// Site registry
// ---------------------------------------------------------------------------
export const MAP_IDS = ["motel", "drivein"] as const;
export type MapId = (typeof MAP_IDS)[number];
export const DEFAULT_MAP_ID: MapId = "motel";

export const MAPS: Record<string, MapDef> = { motel: MOTEL, drivein: buildMap(DRIVEIN) };

export function mapById(id: string | undefined | null): MapDef {
  return (id && MAPS[id]) || MOTEL;
}

// ---------------------------------------------------------------------------
// Legacy aliases: the Pale Lantern motel as plain module constants
// ---------------------------------------------------------------------------
export const MAP_BOUNDS = LOT.BOUNDS;
export const GATE = LOT.GATE;
export const ROAD = LOT.ROAD;
export const FINISH_X = LOT.FINISH_X;
export const ROOMS = MOTEL.rooms;
export const WALLS = MOTEL.walls;
export const DOORS = MOTEL.doors;
export const WALL_BOXES: WallBox[] = MOTEL.wallBoxes;
export const PROPS = MOTEL.props;
export function propAabbs(): AABB[] {
  return MOTEL.propAabbs;
}
export const PROP_AABBS: AABB[] = MOTEL.propAabbs;
/** All static boxes that block player movement. */
export const STATIC_COLLIDERS: AABB[] = MOTEL.staticColliders;
/** Boxes that also block vision (full-height walls; rails and fences do not). */
export const LOS_BLOCKERS: AABB[] = MOTEL.losBlockers;
export const NAV_NODES = MOTEL.navNodes;
export const NAV_EDGES = MOTEL.navEdges;
export const NAV_INDEX: Map<string, number> = MOTEL.navIndex;
export const NAV_ADJ: number[][] = MOTEL.navAdj;
export const PATROL_ROUTES = MOTEL.patrolRoutes;
export const LOOT_SPAWNS = MOTEL.lootSpawns;
export const PART_SPAWNS = MOTEL.partSpawns;
/** Points lamp posts / area lights occupy (render + light). */
export const LAMPS = MOTEL.lamps;
export const HIDE_SPOTS = MOTEL.hideSpots;

/** BFS shortest path by hop count between node indexes. */
export function navPath(from: number, to: number, map: MapDef = MOTEL): number[] {
  if (from === to) return [from];
  const prev = new Int16Array(map.navNodes.length).fill(-1);
  const seen = new Uint8Array(map.navNodes.length);
  const q = [from];
  seen[from] = 1;
  while (q.length) {
    const cur = q.shift()!;
    for (const nb of map.navAdj[cur]!) {
      if (seen[nb]) continue;
      seen[nb] = 1;
      prev[nb] = cur;
      if (nb === to) {
        const path = [to];
        let p = cur;
        while (p !== -1 && p !== from) {
          path.unshift(p);
          p = prev[p]!;
        }
        path.unshift(from);
        return path;
      }
      q.push(nb);
    }
  }
  return [];
}

export function nearestNavNode(x: number, z: number, map: MapDef = MOTEL): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < map.navNodes.length; i++) {
    const n = map.navNodes[i]!;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Rooms use quieter, smoother wheel audio than the weathered exterior. */
export function isIndoorSurface(map: MapDef, x: number, z: number): boolean {
  return map.rooms.some(room => x >= room.x0 && x <= room.x1 && z >= room.z0 && z <= room.z1);
}
