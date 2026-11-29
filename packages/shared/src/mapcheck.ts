// Dev-time validation of a site map (run with tsx). Kept as a permanent
// check: also used by server tests. Defaults to the Pale Lantern motel; pass
// a MapDef to validate any other site.
import { MOTEL, MAPS, type MapDef, WALL_T } from "./map.js";
import { segHitsAabb, circleVsAabb, hasLineOfSight, dist2d, type AABB } from "./math.js";

/** `strict` also rejects nav edges that cross props. New sites must pass
 *  strict; the legacy motel keeps its historical lenient reading (one of its
 *  yard edges clips the front-yard sedan, which the AI slides around). */
export function validateMap(map: MapDef = MOTEL, strict = map.id !== MOTEL.id): string[] {
  const problems: string[] = [];
  const solids: AABB[] = map.staticColliders;
  for (const [a, b] of map.navEdges) {
    const na = map.navNodes[map.navIndex.get(a)!]!;
    const nb = map.navNodes[map.navIndex.get(b)!]!;
    for (const w of map.wallBoxes) {
      if (segHitsAabb(na.x, na.z, nb.x, nb.z, w.aabb)) {
        problems.push(`EDGE ${a}-${b} crosses wall ${JSON.stringify(w.aabb)}`);
      }
    }
    if (!strict) continue;
    // props block players, so the Caretaker and the test bots cannot walk
    // through them either
    for (const p of map.propAabbs) {
      if (segHitsAabb(na.x, na.z, nb.x, nb.z, p)) {
        problems.push(`EDGE ${a}-${b} crosses prop ${JSON.stringify(p)}`);
      }
    }
  }
  const checkPoint = (name: string, x: number, z: number) => {
    for (const c of solids) {
      const r = circleVsAabb(x, z, 0.45, c);
      if (r.hit) {
        problems.push(`${name} (${x},${z}) overlaps collider ${JSON.stringify(c)}`);
        return;
      }
    }
  };
  map.lootSpawns.forEach((s, i) => checkPoint(`loot[${i}]`, s.x, s.z));
  map.partSpawns.forEach((s, i) => checkPoint(`part[${i}]`, s.x, s.z));
  map.playerSpawns.forEach((s, i) => checkPoint(`spawn[${i}]`, s.x, s.z));
  checkPoint("vanStart", map.vanStart.x, map.vanStart.z);
  checkPoint("cartStart", map.cartStart.x, map.cartStart.z);
  for (const n of map.navNodes) checkPoint(`nav ${n.id}`, n.x, n.z);
  // every hide spot's stand point must be open ground, and its snap point
  // must really be inside the prop it hides in
  for (const h of map.hideSpots) {
    checkPoint(`hide ${h.id} stand`, h.standX, h.standZ);
    const inside = map.propAabbs.some((b) => h.x > b.x0 && h.x < b.x1 && h.z > b.z0 && h.z < b.z1);
    if (!inside) problems.push(`hide ${h.id} snap point (${h.x},${h.z}) is not inside a prop`);
    if (dist2d(h.standX, h.standZ, h.x, h.z) > 2.2) problems.push(`hide ${h.id} stand point is too far from its snap point`);
  }
  // every loot / part spawn needs a nav node with clear ground between it and
  // the spawn (a bot paths to the node, then walks the last stretch direct)
  const blockers = map.losBlockers;
  for (const [label, list] of [["loot", map.lootSpawns], ["part", map.partSpawns]] as const) {
    list.forEach((s, i) => {
      const ok = map.navNodes.some((n) => dist2d(n.x, n.z, s.x, s.z) < 5.5 && hasLineOfSight(n.x, n.z, s.x, s.z, blockers));
      if (!ok) problems.push(`${label}[${i}] (${s.x},${s.z}) has no nav node within reach`);
    });
  }
  // the nav graph must be one connected component
  const seen = new Uint8Array(map.navNodes.length);
  const q = [0];
  seen[0] = 1;
  while (q.length) {
    const cur = q.shift()!;
    for (const nb of map.navAdj[cur]!) if (!seen[nb]) { seen[nb] = 1; q.push(nb); }
  }
  map.navNodes.forEach((n, i) => {
    if (!seen[i]) problems.push(`nav ${n.id} is disconnected from the graph`);
  });
  // Escape road + drive-in course: two drive lines (van half-width + margin)
  // must be clear from the course start to the finish line.
  for (const laneZ of [9.3, 12.7]) {
    for (const c of solids) {
      if (segHitsAabb(map.course.START.x, laneZ, map.finishX + 1.5, laneZ, c)) {
        problems.push(`road lane z=${laneZ} blocked by ${JSON.stringify(c)}`);
      }
    }
  }
  // Gate -> park: the autopilot steers a straight line from the last gate to
  // the parking ring; sweep the van's body width along it.
  const gate = map.course.STAGES[map.course.STAGES.length - 1]!;
  const park = map.course.PARK;
  const steps = 60;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = gate.x + (park.x - gate.x) * t;
    const z = gate.z + (park.z - gate.z) * t;
    for (const c of solids) {
      if (circleVsAabb(x, z, 1.35, c).hit) {
        problems.push(`drive-in approach blocked at (${x.toFixed(1)},${z.toFixed(1)}) by ${JSON.stringify(c)}`);
        i = steps + 1;
        break;
      }
    }
  }
  // the gate opening itself must line up with a hole in the west fence
  for (const laneZ of [map.gate.z0 + 0.8, map.gate.z1 - 0.8]) {
    const post: AABB = { x0: map.gate.x - WALL_T / 2, x1: map.gate.x + WALL_T / 2, z0: laneZ - 0.01, z1: laneZ + 0.01 };
    if (solids.some((c) => segHitsAabb(post.x0, laneZ, post.x1, laneZ, c))) {
      problems.push(`gate lane z=${laneZ} is fenced over`);
    }
  }
  return problems;
}

// CLI entry only in Node (this module is also imported by the browser client)
if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("mapcheck.ts")) {
  const which = process.argv[2];
  const maps = which ? [MAPS[which]!].filter(Boolean) : Object.values(MAPS);
  let bad = 0;
  for (const m of maps) {
    const problems = validateMap(m);    if (problems.length === 0) console.log(`MAP OK: ${m.id}`);
    else {
      bad += problems.length;
      problems.forEach((p) => console.log(`[${m.id}] ${p}`));
    }
  }
  if (bad) {
    console.log(`MAP BAD: ${bad} problems`);
    process.exit(1);
  }
}
