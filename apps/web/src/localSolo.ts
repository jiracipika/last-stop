import { TICK_DT } from "@last-stop/shared";
import { World, type GameEvent } from "../../server/src/sim/world.js";
import { handleAction } from "../../server/src/sim/actions.js";

export class LocalSolo {
  readonly world = new World();
  readonly player;
  private elapsed = 0;
  private readonly lastAction = new Map<string, number>();

  constructor(nick: string, color: number, hat: number, private readonly emit: (event: GameEvent) => void) {
    this.world.soloRun = true;
    this.world.arriveEnabled = true;
    this.player = this.world.addPlayer("local", nick, color, true, hat);
    this.world.syncAll();
  }

  advance(dt: number): boolean {
    this.elapsed += dt;
    if (this.elapsed < TICK_DT) return false;
    while (this.elapsed >= TICK_DT) {
      this.elapsed -= TICK_DT;
      this.world.step(TICK_DT);
    }
    for (const event of this.world.events.splice(0)) this.emit(event);
    return true;
  }

  act(data: Record<string, unknown>): void {
    handleAction(this.world, this.player, data, (kind, minGap) => {
      const now = this.world.t;
      if (now - (this.lastAction.get(kind) ?? -Infinity) < minGap) return false;
      this.lastAction.set(kind, now);
      return true;
    }, this.emit);
  }
}
