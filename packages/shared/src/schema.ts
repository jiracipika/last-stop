// Network state schema (Colyseus schema v5 builder API).
// Data-only classes; behavior lives on the server/client.

import { schema, t, type SchemaType } from "@colyseus/schema";

export { ArraySchema, MapSchema } from "@colyseus/schema";

export const PlayerState = schema(
  {
    nick: t.string(),
    color: t.uint8(),
    hat: t.uint8(), // 0 cap, 1 hard hat, 2 beanie, 3 headphones, 4 none
    hidden: t.boolean(), // tucked inside a car/trunk — unseen by The Caretaker
    ready: t.boolean(),
    host: t.boolean(),
    connected: t.boolean(),
    // kinematics (authoritative; client predicts its own)
    x: t.float64(),
    y: t.float64(),
    z: t.float64(),
    yaw: t.float64(),
    pitch: t.float64(),
    vx: t.float64(),
    vz: t.float64(),
    inputSeq: t.uint32(),
    grounded: t.boolean(),
    hp: t.float64(),
    stamina: t.float64(),
    downed: t.boolean(),
    dead: t.boolean(),
    bleedAt: t.float64(), // server time when bleedout ends (0 = n/a)
    flashlight: t.boolean(),
    sprinting: t.boolean(),
    carrying: t.string(), // item id or "" (hands-carry: heavy cargo, deliveries)
    // body inventory: up to SLOTS.COUNT stowed small-item ids ("" = empty)
    slots: t.array("string"),
    slotSel: t.uint8(), // active slot index 0..2
    budget: t.uint8(), // gas-station money left (lobby shop)
    hasFlashlight: t.boolean(), // bought at the gas station this shift
    caffeinated: t.boolean(), // truck-stop coffee: faster stamina regen
    seat: t.uint8(), // 0 = on foot, 1..4 van seats (1 = driver), 5/6 cart driver/passenger
    driving: t.boolean(),
    // dead-body recovery: sid of the body this player is hauling ("" = none)
    // and, on the corpse itself, whether it has been loaded into the van
    carryBody: t.string(),
    bodyVan: t.boolean(),
    // stats
    noiseScore: t.float64(),
    deliveredValue: t.float64(),
    deliveredCount: t.uint8(),
    rescues: t.uint8(),
    biggestLoss: t.float64(),
    lossItem: t.string(),
    downedCount: t.uint8(),
    gear: t.uint8(), // 0 boots, 1 roller skates, 2 skateboard
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

export const ItemState = schema(
  {
    defId: t.string(),
    // 0 world, 1 carried, 2 stored in van, 3 consumed (installed/removed)
    state: t.uint8(),
    x: t.float64(),
    y: t.float64(),
    z: t.float64(),
    yaw: t.float64(),
    value: t.float64(),
    damage: t.float64(),
    h0: t.string(), // sessionId holding handle 0
    h1: t.string(), // sessionId holding handle 1
    secured: t.boolean(),
  },
  "ItemState",
);
export type ItemState = SchemaType<typeof ItemState>;

export const EnemyState = schema(
  {
    x: t.float64(),
    z: t.float64(),
    yaw: t.float64(),
    // 0 patrol, 1 investigate, 2 chase, 3 windup, 4 recover, 5 force-door
    ai: t.uint8(),
    forcing: t.string(), // door id being forced
    chaseSid: t.string(), // session id it is chasing ("" = hunting nobody)
    phase: t.uint8(), // escalation 1..3
  },
  "EnemyState",
);
export type EnemyState = SchemaType<typeof EnemyState>;

export const VanState = schema(
  {
    x: t.float64(),
    z: t.float64(),
    yaw: t.float64(),
    speed: t.float64(),
    pullT: t.float64(), // 0..1 eased progress of the success pull-away (0 = not pulling)
    doorsOpen: t.boolean(),
    lightsOn: t.boolean(),
    partInstalled: t.boolean(),
    strapped: t.boolean(),
    driver: t.string(),
    cargo: t.array("string"), // item ids stored inside
  },
  "VanState",
);
export type VanState = SchemaType<typeof VanState>;

export const CartState = schema(
  {
    x: t.float64(),
    z: t.float64(),
    yaw: t.float64(),
    speed: t.float64(),
    driver: t.string(),
  },
  "CartState",
);
export type CartState = SchemaType<typeof CartState>;

export const MarkerState = schema(
  {
    kind: t.string(), // ping | quick | info
    text: t.string(),
    x: t.float64(),
    y: t.float64(),
    z: t.float64(),
    by: t.string(),
    at: t.float64(), // server clock seconds
  },
  "MarkerState",
);
export type MarkerState = SchemaType<typeof MarkerState>;

// Drive-in course + exit-driver designation. `stage` counts threaded gates
// (0..3; 3 = course complete). `driver` is the player currently holding the
// wheel during the drive-in and FREEZES at completion as the designated exit
// driver — the van may not leave without them (or their body) aboard.
export const CourseState = schema(
  {
    stage: t.uint8(),
    driver: t.string(), // "" = nobody designated
    autopilot: t.boolean(), // stall failsafe: the van is bringing itself in
  },
  "CourseState",
);
export type CourseState = SchemaType<typeof CourseState>;

export const DoorState = schema(
  {
    id: t.string(),
    open: t.boolean(),
  },
  "DoorState",
);
export type DoorState = SchemaType<typeof DoorState>;

export const RoomState = schema(
  {
    phase: t.string(),
    code: t.string(),
    seed: t.uint32(),
    now: t.float64(), // server clock seconds (for timers)
    endsAt: t.float64(), // mission end time (server clock seconds, 0 = n/a)
    quota: t.float64(),
    lootTotal: t.float64(),
    salvage: t.float64(),
    escalation: t.uint8(),
    gateOpen: t.boolean(),
    modifiers: t.array("string"),
    outcome: t.string(), // "", "escaped", "timeout", "wipe"
    resultsJson: t.string(),
    // site + solo-run bookkeeping
    mapId: t.string(), // site the current/last shift is played on
    nextMapId: t.string(), // site the host picked for the next shift (lobby)
    solo: t.boolean(), // this room is a solo run (rounds, no crew)
    round: t.uint8(), // current solo round (1-based; 0 = co-op room)
    roundsCleared: t.uint8(), // rounds cleared so far in the run
    banked: t.float64(), // salvage banked across the run
    players: t.map(PlayerState),
    items: t.map(ItemState),
    doors: t.map(DoorState),
    enemy: EnemyState,
    van: VanState,
    cart: CartState,
    course: CourseState,
    markers: t.array(MarkerState),
  },
  "RoomState",
);
export type RoomState = SchemaType<typeof RoomState>;
