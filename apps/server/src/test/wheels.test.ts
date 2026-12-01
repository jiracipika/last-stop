import { expect, it } from "vitest";
import { World } from "../sim/world.js";
import { handleAction } from "../sim/actions.js";

it("reserves one rider slot and releases it when the rider switches to boots", () => {
  const world = new World();
  const a = world.addPlayer("a", "A", 0, true);
  const b = world.addPlayer("b", "B", 1, false);
  const choose = (player: typeof a, gear: number) =>
    handleAction(world, player, { k: "gear", gear }, () => true, () => {});
  choose(a, 1);
  choose(b, 2);
  expect(b.gear).toBe(0);
  expect(world.effectiveSpeed(a) / world.effectiveSpeed(b)).toBeCloseTo(1.12);
  choose(a, 0);
  choose(b, 2);
  expect(world.state.players.get("b")!.gear).toBe(2);
  expect(world.effectiveSpeed(b) / world.effectiveSpeed(a)).toBeCloseTo(1.16);
});
