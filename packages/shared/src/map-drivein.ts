// SITE 2 — the STARLITE drive-in: a dead outdoor theater and its snack-bar
// block. Same lot envelope and west gate as the motel (see map.ts), a
// completely different interior:
//
//   north   [ SCREEN tower x -30..-10 ]   [ snack bar block x -2..18 ]
//             Projection | Office | Cold Store      (z -24..-20)
//             Reel corridor                 (z -20..-16)
//             Snack Bar | Kitchen | Storeroom        (z -16..-8)
//   centre  parking field with speaker poles, a dead pickup (bed = hide),
//           a station wagon (cabin = hide), a rusted RV, projector tower
//   east    service yard: dumpster (hide), generator shed
//   south   gas station (kiosk + pumps, the cart) · playground · impound pen
//
//           with a trunk junker (hide)

import type { MapInput, PropDef, SpawnPoint, StallSpec } from "./map.js";

const DW = 1.2;

const ROOMS = [
  { id: "SNACK", label: "Snack Bar", x0: -2, z0: -16, x1: 4, z1: -8, floor: "carpet" as const },
  { id: "KIT", label: "Kitchen", x0: 4, z0: -16, x1: 11, z1: -8, floor: "vinyl" as const },
  { id: "STO", label: "Storeroom", x0: 11, z0: -16, x1: 18, z1: -8, floor: "concrete" as const },
  { id: "COR", label: "Reel Corridor", x0: -2, z0: -20, x1: 18, z1: -16, floor: "vinyl" as const },
  { id: "BOOTH", label: "Projection", x0: -2, z0: -24, x1: 5, z1: -20, floor: "carpet" as const },
  { id: "OFF", label: "Office", x0: 5, z0: -24, x1: 11, z1: -20, floor: "carpet" as const },
  { id: "COLD", label: "Cold Store", x0: 11, z0: -24, x1: 18, z1: -20, floor: "concrete" as const },
  { id: "SHED", label: "Generator Shed", x0: 24, z0: -24, x1: 32, z1: -16, floor: "garage" as const },
];

const PROPS: PropDef[] = [
  // snack-bar front, under the awning
  { kind: "vending", x: 4.9, z: -7.3, w: 1.3, d: 0.9 },
  { kind: "vending", x: 12.6, z: -7.3, w: 1.3, d: 0.9 },
  // parking field
  { kind: "truck", x: -24, z: -9, w: 4.8, d: 2.1 },
  { kind: "car", x: -14, z: -2, w: 4.4, d: 1.9 },
  { kind: "rv", x: -26, z: -15.5, w: 5.6, d: 2.3 },
  { kind: "booth", x: -27, z: 3, w: 1.2, d: 1.6 },
  { kind: "tower", x: -9, z: 6.5, w: 1.6, d: 1.6 },
  { kind: "sign", x: -13, z: 6.5, w: 1.1, d: 1.1 },
  // inside the block
  { kind: "counter", x: 5.5, z: -12.2, w: 2.4, d: 1.0 },
  { kind: "shelf", x: 12, z: -12, w: 1, d: 5 },
  { kind: "shelf", x: 17, z: -12, w: 1, d: 5 },
  { kind: "workbench", x: 8, z: -23.3, w: 3.4, d: 0.9 },
  { kind: "projector", x: 1.5, z: -22.9, w: 1.2, d: 0.9 },
  { kind: "generator", x: 15, z: -22.6, w: 2.2, d: 1.6 },
  // service yard + shed
  { kind: "dumpster", x: 19.5, z: -5.5, w: 2.2, d: 1.3 },
  { kind: "dumpster", x: 21, z: -22.5, w: 2.2, d: 1.3 },
  { kind: "tires", x: 30, z: -18.5, w: 1.6, d: 1.6 },
  // playground
  { kind: "dome", x: -8, z: 23, w: 3, d: 3 },
  // impound pen
  { kind: "car", x: 26, z: 19, w: 4.4, d: 1.9 },
  // gas-station corner (south-west) — same stop as the motel
  { kind: "kiosk", x: -30.2, z: 21.8, w: 3.2, d: 2.4 },
  { kind: "pumps", x: -26.6, z: 18.4, w: 1.0, d: 3.4 },
];

/** true when (x,z) sits inside a prop's footprint grown by `pad` */
function nearProp(x: number, z: number, pad: number): boolean {
  return PROPS.some((p) => Math.abs(x - p.x) < p.w / 2 + pad && Math.abs(z - p.z) < p.d / 2 + pad);
}

// painted stalls + bumpers down the parking field (cosmetic: no colliders)
const STALLS: StallSpec[] = [];
for (const z of [-16, -11, -6, -1]) {
  for (let x = -30; x <= -6; x += 3) {
    if (nearProp(x, z + 1.9, 0.4)) continue;
    STALLS.push({ x, z });
  }
}

// speaker poles on the stall lines (cosmetic)
const SPEAKERS: { x: number; z: number }[] = [];
for (const z of [-17.4, -12.4, -7.4, -2.4]) {
  for (let x = -28.5; x <= -7; x += 3) {
    if (nearProp(x, z, 0.5)) continue;
    SPEAKERS.push({ x, z });
  }
}

export const DRIVEIN: MapInput = {
  id: "drivein",
  name: "Starlite Drive-In",
  short: "STARLITE",
  doc: "STARLITE SITE",
  tagline: "The screen has been dark for thirty years. The snack bar still has stock, the projector still has a cap, and the Caretaker still has the keys.",
  bounds: { x0: -34, z0: -26, x1: 34, z1: 26 },
  gate: { x: -34, z0: 6.4, z1: 15.6, w: 9.2, h: 3.4 },
  road: { x0: -70, x1: -34, z0: 6, z1: 16 },
  finishX: -56,
  rooms: ROOMS,
  walls: [
    { axis: "x", at: -26, from: -34, to: 34, h: 2, kind: "fence" },
    { axis: "x", at: 26, from: -34, to: 34, h: 2, kind: "fence" },
    { axis: "z", at: 34, from: -26, to: 26, h: 2, kind: "fence" },
    { axis: "z", at: -34, from: -26, to: 6.4, h: 2, kind: "fence" },
    { axis: "z", at: -34, from: 15.6, to: 26, h: 2, kind: "fence" },
    { axis: "x", at: 6, from: -70, to: -34, h: 2, kind: "fence" },
    { axis: "x", at: 16, from: -70, to: -34, h: 2, kind: "fence" },
    { axis: "z", at: -70, from: 6, to: 16, h: 2, kind: "fence" },

    // the screen: one tall slab across the north-west; a narrow dead lane
    // runs behind it
    { axis: "x", at: -23, from: -30, to: -10, h: 7.5, kind: "screen" },

    // snack-bar block shell
    { axis: "z", at: -2, from: -24, to: -8, h: 3.4, kind: "wall", gaps: [{ c: -18, w: DW }] },
    { axis: "z", at: 18, from: -24, to: -8, h: 3.4, kind: "wall", gaps: [{ c: -18, w: DW }] },
    { axis: "x", at: -24, from: -2, to: 18, h: 3.4, kind: "wall" },
    // corridor north wall (back rooms' doors)
    { axis: "x", at: -20, from: -2, to: 18, h: 3.4, kind: "wall", gaps: [{ c: 1.5, w: DW }, { c: 8, w: DW }, { c: 14.5, w: DW }] },
    // corridor south wall (front rooms' back doors)
    { axis: "x", at: -16, from: -2, to: 18, h: 3.4, kind: "wall", gaps: [{ c: 1, w: DW }, { c: 7.5, w: DW }, { c: 14.5, w: DW }] },
    // front wall (doors on the lot)
    { axis: "x", at: -8, from: -2, to: 18, h: 3.4, kind: "wall", gaps: [{ c: 1, w: DW }, { c: 7.5, w: 1.4 }, { c: 14.5, w: DW }] },
    // front room dividers
    { axis: "z", at: 4, from: -16, to: -8, h: 3.4, kind: "wall" },
    { axis: "z", at: 11, from: -16, to: -8, h: 3.4, kind: "wall" },
    // back room dividers
    { axis: "z", at: 5, from: -24, to: -20, h: 3.4, kind: "wall" },
    { axis: "z", at: 11, from: -24, to: -20, h: 3.4, kind: "wall" },

    // generator shed (east, open bay on its south face)
    { axis: "x", at: -24, from: 24, to: 32, h: 3, kind: "wall" },
    { axis: "x", at: -16, from: 24, to: 32, h: 3, kind: "wall", gaps: [{ c: 28, w: 2.4 }] },
    { axis: "z", at: 24, from: -24, to: -16, h: 3, kind: "wall" },
    { axis: "z", at: 32, from: -24, to: -16, h: 3, kind: "wall" },

    // impound pen (south-east): entered from the lot through one gap
    { axis: "x", at: 4, from: 16, to: 34, h: 2.4, kind: "fence", gaps: [{ c: 25, w: 3 }] },
    { axis: "z", at: 16, from: 4, to: 26, h: 2.4, kind: "fence" },
  ],
  doors: [
    { id: "d_snack", axis: "x", cx: 1, cz: -8, w: DW, startOpen: true },
    { id: "d_kit", reverseHinge: true, axis: "x", cx: 7.5, cz: -8, w: 1.4, startOpen: false },
    { id: "d_sto", axis: "x", cx: 14.5, cz: -8, w: DW, startOpen: false },
    { id: "b_snack", axis: "x", cx: 1, cz: -16, w: DW, startOpen: false },
    { id: "b_kit", axis: "x", cx: 7.5, cz: -16, w: DW, startOpen: false },
    { id: "b_sto", axis: "x", cx: 14.5, cz: -16, w: DW, startOpen: false },
    { id: "b_booth", axis: "x", cx: 1.5, cz: -20, w: DW, startOpen: false },
    { id: "b_off", axis: "x", cx: 8, cz: -20, w: DW, startOpen: false },
    { id: "b_cold", axis: "x", cx: 14.5, cz: -20, w: DW, startOpen: false },
    { id: "d_west", axis: "z", cx: -2, cz: -18, w: DW, startOpen: false },
    { id: "d_east", axis: "z", cx: 18, cz: -18, w: DW, startOpen: false },
  ],
  props: PROPS,
  navNodes: [
    // lot grid
    { id: "L1", x: -12, z: 10 }, { id: "L2", x: 0, z: 8 }, { id: "L3", x: 12, z: 10 },
    { id: "L4", x: -12, z: 20 }, { id: "L5", x: 0, z: 20 }, { id: "L6", x: 12, z: 20 },
    { id: "L7", x: 0, z: 3 }, { id: "L8", x: -20, z: 4 }, { id: "L9", x: 21, z: 1.5 }, { id: "LY", x: 12, z: 1 },
    { id: "LW", x: -24, z: 7 }, { id: "GT", x: -30, z: 11 },
    // parking field
    { id: "Y1", x: -6, z: -1.5 }, { id: "Y2", x: -14, z: -6 }, { id: "Y3", x: 4, z: -1.5 },
    { id: "Y4", x: -20, z: -1.5 }, { id: "Y5", x: -19, z: -6.5 }, { id: "YW", x: -24.5, z: -5.5 },
    { id: "YS", x: -13, z: -5.5 }, { id: "YN", x: -6, z: -13 }, { id: "YN2", x: -18.5, z: -13 },
    { id: "TW", x: -28, z: -9 }, { id: "TWS", x: -27.5, z: -12.5 },
    { id: "XW", x: -31.2, z: -19 }, { id: "XE", x: -9.5, z: -21 },
    { id: "SW1", x: -30.5, z: -24.3 }, { id: "SW2", x: -20, z: -24.3 }, { id: "SW3", x: -9.6, z: -24.3 },
    // walkway in front of the snack bar
    { id: "W1", x: 1, z: -5.5 }, { id: "W2", x: 7.5, z: -5.6 }, { id: "W3", x: 14.5, z: -5.5 },
    // front rooms, corridor, back rooms
    { id: "RN1", x: 1, z: -11.5 }, { id: "RN2", x: 7.5, z: -11.5 }, { id: "RN3", x: 14.5, z: -11.5 },
    { id: "C1", x: 1, z: -18 }, { id: "C2", x: 7.5, z: -18 }, { id: "C3", x: 14.5, z: -18 },
    { id: "CW", x: -0.8, z: -18 }, { id: "OW", x: -3.2, z: -18 },
    { id: "CE", x: 17, z: -18 }, { id: "OE", x: 19.2, z: -18 },
    { id: "BN1", x: 1.5, z: -21.5 }, { id: "BN2", x: 8, z: -21.3 }, { id: "BN3", x: 14.5, z: -21.2 },
    // service yard + shed
    { id: "EY", x: 21.5, z: -9 }, { id: "SH0", x: 28, z: -14.6 }, { id: "SH1", x: 28, z: -20 }, { id: "SH2", x: 25.5, z: -21.5 },
    // impound pen (PG is the gap on its north fence)
    { id: "PG", x: 25, z: 2.2 }, { id: "P0", x: 25, z: 6.5 }, { id: "P1", x: 31, z: 10 }, { id: "P2", x: 19.5, z: 15 },
    { id: "P3", x: 19.5, z: 22.5 }, { id: "P4", x: 31, z: 23.5 },
  ],
  navEdges: [
    // lot grid
    ["L1", "L2"], ["L2", "L3"], ["L4", "L5"], ["L5", "L6"],
    ["L1", "L4"], ["L2", "L5"], ["L3", "L6"], ["L7", "L2"], ["L7", "L3"],
    ["L7", "L8"], ["L8", "L1"], ["LY", "L3"], ["LY", "L9"], ["LY", "L7"], ["LY", "Y3"], ["LY", "PG"],
    ["LW", "L4"], ["LW", "L8"], ["LW", "GT"], ["GT", "L4"],
    // parking field
    ["Y1", "Y3"], ["Y1", "YN"], ["Y2", "Y1"], ["Y2", "Y4"], ["Y2", "Y5"], ["Y2", "YS"], ["Y2", "YN"],
    ["Y1", "YS"], ["YS", "Y4"], ["YS", "YN"],
    ["Y4", "Y5"], ["Y4", "L8"], ["Y5", "L8"], ["Y5", "YW"], ["YW", "LW"], ["YW", "L8"], ["YW", "TW"],
    ["YN2", "Y5"], ["YN2", "YN"], ["YN2", "TWS"], ["TWS", "TW"],
    ["TW", "XW"], ["XW", "SW1"], ["SW1", "SW2"], ["SW2", "SW3"], ["SW3", "XE"], ["XE", "YN"],
    ["Y1", "L7"], ["Y3", "L7"], ["Y1", "W1"], ["Y3", "W2"], ["Y3", "W1"],
    // snack bar: walkway + rooms + corridor + back rooms
    ["W1", "W2"], ["W2", "W3"], ["W1", "RN1"], ["W2", "RN2"], ["W3", "RN3"],
    ["RN1", "C1"], ["RN2", "C2"], ["RN3", "C3"],
    ["C1", "C2"], ["C2", "C3"], ["C1", "CW"], ["CW", "OW"], ["OW", "YN"], ["C3", "CE"], ["CE", "OE"],
    ["C1", "BN1"], ["C2", "BN2"], ["C3", "BN3"],
    // service yard + shed
    ["OE", "EY"], ["L9", "EY"], ["EY", "W3"], ["EY", "SH0"], ["SH0", "SH1"], ["SH1", "SH2"], ["L9", "PG"],
    // impound pen
    // impound pen (entered through the PG gap on its north fence)
    ["PG", "P0"], ["P0", "P1"], ["P0", "P2"], ["P2", "P3"], ["P1", "P4"], ["P3", "P4"],
  ],
  patrolRoutes: [
    ["W1", "W2", "W3", "RN3", "C3", "C2", "C1", "RN1"],
    ["C1", "BN1", "C2", "BN2", "C3", "BN3", "C3", "C2", "C1"],
    ["Y1", "Y2", "Y4", "Y5", "L8", "LW", "GT"],
    ["L9", "EY", "SH0", "SH1", "SH2", "SH0", "EY", "W3"],
    ["L6", "P0", "P1", "P4", "P3", "P2", "P0"],
    ["GT", "XW", "SW1", "SW2", "SW3", "XE", "YN"],
    ["L8", "LW", "GT", "LW", "L4", "L5", "L6", "L3", "L2", "L1"],
  ],
  playerSpawns: [
    { x: -0.6, z: 9.6, yaw: Math.PI },
    { x: 4.2, z: 10.2, yaw: Math.PI },
    { x: -3, z: 11.5, yaw: Math.PI },
    { x: 4.2, z: 14.5, yaw: Math.PI },
  ],
  vanStart: { x: 2, z: 13.5, yaw: Math.PI },
  course: {
    START: { x: -66, z: 11, yaw: Math.PI / 2 },
    STAGES: [
      { x: -58, z: 11, r: 4.2 },
      { x: -46, z: 11, r: 4.2 },
      { x: -34, z: 11, r: 4.6 },
    ],
    PARK: { x: 2, z: 13.5, r: 3.4 },
    STALL_S: 45,
  },
  cartStart: { x: -23.6, z: 19.6, yaw: Math.PI / 2 },
  lootSpawns: [
    { x: -0.5, z: -13.5, tag: "SNACK" }, { x: 2.5, z: -10.5, tag: "SNACK" }, { x: 3.2, z: -14.8, tag: "SNACK" },
    { x: 6.5, z: -14.8, tag: "KIT" }, { x: 9.8, z: -11, tag: "KIT" }, { x: 5.4, z: -9.3, tag: "KIT" },
    { x: 14.5, z: -13.5, tag: "STO" }, { x: 15.2, z: -9.6, tag: "STO" }, { x: 13.4, z: -10.4, tag: "STO" },
    { x: 5, z: -18, tag: "COR" }, { x: 11, z: -18, tag: "COR" }, { x: -0.8, z: -16.9, tag: "COR" },
    { x: 0.5, z: -21.5, tag: "BOOTH" }, { x: 3.5, z: -22.4, tag: "BOOTH" },
    { x: 6.4, z: -21.2, tag: "OFF" }, { x: 9.8, z: -21.5, tag: "OFF" },
    { x: 12.6, z: -21.2, tag: "COLD" }, { x: 16.8, z: -21, tag: "COLD" },
    { x: -21.5, z: -6.8, tag: "FIELD" }, { x: -11.6, z: -3.9, tag: "FIELD" },
    { x: -18.5, z: -14, tag: "FIELD" }, { x: -30, z: -5, tag: "FIELD" }, { x: -27, z: -20.5, tag: "FIELD" },
    { x: 4.9, z: -5.9, tag: "WALK" }, { x: 12.6, z: -5.9, tag: "WALK" },
    { x: 26, z: -21, tag: "SHED" }, { x: 30, z: -20, tag: "SHED" }, { x: 26, z: -17.5, tag: "SHED" },
    { x: 20, z: 8, tag: "PEN" }, { x: 30, z: 9, tag: "PEN" }, { x: 19, z: 22.5, tag: "PEN" }, { x: 31, z: 23.5, tag: "PEN" },
    { x: -28, z: -24.4, tag: "SCREEN" }, { x: -14, z: -24.4, tag: "SCREEN" },
  ],
  partSpawns: [
    { x: 8, z: -22.3, tag: "office workbench" },
    { x: 15, z: -21.3, tag: "generator housing" },
    { x: 1.5, z: -21.9, tag: "projection booth" },
  ],
  lamps: [
    { x: -10, z: 8 }, { x: 14, z: 8 }, { x: -10, z: 20 }, { x: 14, z: 20 },
    { x: -19, z: -11 }, { x: 24, z: -12 }, { x: 27, z: 14 }, { x: -29, z: -2 },
  ],
  hideSpots: [
    // station wagon on the parking field: climb in through the driver door
    { id: "carA", kind: "car", standX: -14.1, standZ: -0.1, x: -14, z: -1.85, doorX: -14.7, doorZ: -1.06, doorYaw: 0, paint: "teal" },
    // pickup truck: fold yourself into the bed under the tonneau lid
    { id: "truck", kind: "trunk", standX: -27.1, standZ: -9, x: -25.3, z: -9.3, doorX: -25.45, doorZ: -10, doorYaw: 0, lidW: 1.5, lidD: 2, lidY: 1.05, paint: "primer" },
    // sedan in the impound pen — trunk
    { id: "carB", kind: "trunk", standX: 23.6, standZ: 20.4, x: 24.3, z: 19.5, doorX: 24.23, doorZ: 19.38, doorYaw: 0, lidW: 0.55, lidD: 0.57, lidY: 0.96, paint: "primer" },
    // service-yard dumpster — climb in under the tip-up lid
    { id: "dump1", kind: "trunk", standX: 19.5, standZ: -4, x: 19.5, z: -5.5, doorX: 19.5, doorZ: -6.15, doorYaw: 0, lidW: 2.3, lidD: 1.4, lidY: 1.16 },
  ],
  briefHints: [
    "The wagon on the field, the pickup bed, the pen sedan's trunk and the yard dumpster open if you need to disappear. (E)",
    "The van will not leave without the exit driver — downed, stabilize them; gone, carry the body home. (E)",
  ],
  theme: {
    lampColor: 0xc9e9d6,
    lampGlow: "rgba(185,230,205,0.5)",
    sky: 0x111a1c,
    hemi: 0.6,
    roofs: [
      { x: 8, z: -16, w: 21, d: 17, y: 3.55, h: 0.35 },
      { x: 28, z: -20, w: 8.4, d: 8.4, y: 3.15, h: 0.3 },
    ],
    awning: { x: 8, z: -6.5, w: 21, d: 3.4, y: 3.05, posts: [-1, 4.2, 10.8, 17] },
    windows: [-0.9, 2.8, 5.6, 9.6, 12.6, 16.6].map((x) => ({ x, z: -7.8, axis: "x" as const, face: 1 as const })),
    plates: [
      { text: "SNACK BAR", x: 1, y: 1.95, z: -7.83, style: "plate" },
      { text: "KITCHEN", x: 7.5, y: 2.32, z: -7.83, style: "plate" },
      { text: "STORAGE", x: 14.5, y: 1.95, z: -7.83, style: "plate" },
      { text: "REELS", x: 1, y: 1.95, z: -16.17, style: "plate", rotY: Math.PI },
      { text: "REELS", x: 7.5, y: 1.95, z: -16.17, style: "plate", rotY: Math.PI },
      { text: "REELS", x: 14.5, y: 1.95, z: -16.17, style: "plate", rotY: Math.PI },
      { text: "PROJECTION", x: 1.5, y: 1.95, z: -19.83, style: "plate" },
      { text: "OFFICE", x: 8, y: 1.95, z: -19.83, style: "plate" },
      { text: "COLD STORE", x: 14.5, y: 1.95, z: -19.83, style: "plate" },
    ],
    porches: [
      { x: 1, z: -7.72, works: true }, { x: 7.5, z: -7.72, works: false }, { x: 14.5, z: -7.72, works: true },
    ],
    lights: [
      // snack bar: steady cool tube
      { x: 1, y: 2.98, z: -12, intensity: 14, color: 0xcfe0e8, style: 1, fixture: "tube", seed: 3 },
      // kitchen: the tube is failing
      { x: 7.5, y: 2.98, z: -12, intensity: 12, color: 0xd8e2e6, style: 2, fixture: "tube", seed: 5 },
      // storeroom: one weak warm bulb
      { x: 14.5, y: 2.6, z: -12, intensity: 5, color: 0xe6ad61, style: 0, fixture: "bulb", seed: 9 },
      // reel corridor: two tubes, the east one cutting out
      { x: 3, y: 2.98, z: -18, intensity: 11, color: 0xbfd4dc, style: 1, fixture: "tube", seed: 4 },
      { x: 12, y: 2.98, z: -18, intensity: 11, color: 0xbfd4dc, style: 2, fixture: "tube", seed: 6 },
      // projection: the booth lamp is on and nobody is watching
      { x: 1.5, y: 2.5, z: -22, intensity: 6, color: 0xffd9a0, style: 0, fixture: "bulb", seed: 10 },
      // office: warm desk bulb
      { x: 8, y: 2.6, z: -22, intensity: 5.5, color: 0xe6ad61, style: 0, fixture: "bulb", seed: 12 },
      // cold store: blue, strobing
      { x: 14.5, y: 2.7, z: -22, intensity: 8, color: 0xa8cfe8, style: 2, fixture: "tube", seed: 8 },
      // screen wash: pale floods on the field in front of the dead screen
      { x: -26, y: 5, z: -21, intensity: 12, color: 0xbfe0d8, style: 0, fixture: "none", seed: 14 },
      { x: -14, y: 5, z: -21, intensity: 12, color: 0xbfe0d8, style: 0, fixture: "none", seed: 15 },
      // bug-lamp on the snack-bar east wall — the only light near the dumpster
      { x: 18.3, y: 2.3, z: -5.5, intensity: 5.5, color: 0xe6ad61, style: 1, fixture: "bulb", seed: 13 },
      // shed work lamp stays red even in blackout — the emergency circuit
      { x: 27.6, y: 2.6, z: -16.4, intensity: 8, color: 0xb63d35, style: 3, fixture: "bulb", seed: 11, essential: true },
    ],
    pools: [
      { color: "rgba(170,215,230,0.4)", radius: 2.4, x: 1, z: -6.8, alpha: 0.4 },
      { color: "rgba(230,173,97,0.35)", radius: 2.2, x: 19.6, z: -5.5, alpha: 0.45 },
      { color: "rgba(190,225,215,0.35)", radius: 4.5, x: -26, z: -21, alpha: 0.35 },
      { color: "rgba(190,225,215,0.35)", radius: 4.5, x: -14, z: -21, alpha: 0.35 },
    ],
    stalls: STALLS,
    puddles: [
      { x: -17.5, z: 2.2, w: 5.5, d: 2.6, rot: 0.4 }, { x: -8.4, z: 10.3, w: 4.6, d: 2.8, rot: 1.7 },
      { x: 6.6, z: 17.6, w: 3.9, d: 2.7, rot: 0.6 }, { x: 17.3, z: -11.4, w: 4.4, d: 2.6, rot: 2.3 },
      { x: 26.4, z: 10.6, w: 5.1, d: 3.0, rot: 0.4 }, { x: -28.1, z: -19.4, w: 4.6, d: 2.4, rot: 1.5 },
      { x: -23.3, z: 16.0, w: 6.4, d: 3.7, rot: 2.3 }, { x: -30.1, z: 9.9, w: 4.7, d: 2.4, rot: 1.4 },
    ],
    oil: [{ x: -24, z: -7, s: 3.4 }, { x: -26, z: -13.6, s: 2.8 }, { x: 26, z: 17, s: 3.2 }],
    dust: [{ x: 1, y: 0.8, z: -12, seed: 0xe157 }, { x: 28, y: 1.0, z: -20, seed: 0xe158 }],
    gravel: [
      { x: -20, z: -24.4, w: 26, d: 2.6 }, { x: 25, z: 15, w: 18, d: 21.6 },
      { x: 27, z: -11, w: 13.6, d: 30 }, { x: -20, z: -10, w: 28, d: 24 },
    ],
    cones: [[-3.2, 5.4, 1.1], [2.4, 4.6, 2.0], [-15.5, 12.2, 0.6], [22.5, -1.4, 1.8]],
    junk: [[-17, 9], [9, 18], [-29, 1], [30, 2], [22, -19.8], [-4.5, -3.8]],
    speakers: SPEAKERS,
  },
};

export type { SpawnPoint };
