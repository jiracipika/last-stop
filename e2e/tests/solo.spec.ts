// SOLO RUN + RECOVERY SITES in a real browser: the title's Solo run opens a
// sealed crew room with the round ladder (no ready-up), Clock in deals a
// briefing that names the site, and the crew room's site switch rebuilds the
// rendered lot before the shift starts.
import { test, expect, type Page } from "@playwright/test";

async function openTitle(page: Page): Promise<void> {
  await page.goto("http://127.0.0.1:5173");
  // same cold-boot budget as the other specs: the software-rendered title and
  // the first room patch can both take seconds under load
  await page.locator(".game-title").waitFor({ timeout: 30000 });
  await page.locator("input[maxlength='16']").fill("Loner");
}

/** live room + engine site, read through the dev hook */
function live(page: Page): Promise<{ mapId: string; next: string; solo: boolean; round: number; phase: string; engine: string }> {
  return page.evaluate(() => {
    const ls = (window as any).__laststop;
    const st = ls.net.state;
    return {
      mapId: st?.mapId ?? "",
      next: st?.nextMapId ?? "",
      solo: !!st?.solo,
      round: st?.round ?? -1,
      phase: st?.phase ?? "",
      engine: ls.engine()?.map?.id ?? "",
    };
  });
}

test("local solo clocks in with matchmaking unavailable", async ({ page }) => {
  await page.route("**/matchmake/**", (route) => route.abort());
  const sockets: string[] = [];
  page.on("websocket", (socket) => {
    if (socket.url().includes(":2667")) sockets.push(socket.url());
  });
  await openTitle(page);
  await page.getByRole("button", { name: "Play solo locally" }).click();
  await expect(page.locator(".run-card")).toContainText("ROUND 1");
  await page.getByRole("button", { name: "Clock in" }).click();
  await expect(page.locator(".briefing")).toBeVisible();
  await expect.poll(async () => (await live(page)).phase, { timeout: 30000 }).toBe("arrive");
  expect(sockets).toEqual([]);
});

test("solo run: the crew room shows the ladder, Clock in skips ready-up, the briefing names the site", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openTitle(page);
  await page.getByText("More ways to play", { exact: true }).click();
  await page.getByRole("button", { name: "Solo run (online)" }).click();
  await expect(page.locator(".run-card")).toBeVisible({ timeout: 30000 });
  await expect(page.locator(".run-card")).toContainText("ROUND 1");
  // one seat, no ready-up dance, no empty chairs
  await expect(page.getByRole("button", { name: "Ready up" })).toHaveCount(0);
  await expect(page.locator(".roster .empty")).toHaveCount(0);
  await expect(page.locator(".site-name")).toHaveText("Pale Lantern Motel");
  await expect.poll(async () => (await live(page)).solo, { timeout: 15000 }).toBe(true);

  await page.getByRole("button", { name: "Clock in" }).click();
  await expect(page.locator(".briefing")).toBeVisible({ timeout: 30000 });
  await expect(page.locator(".briefing h1")).toContainText("PALE LANTERN MOTEL");
  await expect(page.locator(".briefing-meta")).toContainText("SOLO RUN · ROUND 1");
  await expect(page.locator(".briefing-run")).toContainText("Round 1 of the run");
  // the site's own hiding-spot line, not a hard-coded one
  await expect(page.locator(".briefing-hide").first()).toContainText("junkers out front");

  // into the shift: the HUD carries the round tag and the site name
  await expect(page.locator(".timer")).toBeVisible({ timeout: 60000 });
  await expect(page.locator(".shift-directive .round-tag")).toContainText("ROUND 1");
  await expect(page.locator(".shift-directive")).toContainText("Pale Lantern Motel");
  const st = await live(page);
  expect(st.round).toBe(1);
  expect(st.solo).toBe(true);
  expect(st.engine).toBe("motel");
  expect(errors).toEqual([]);
}, 150000);

test("the crew room's site switch rebuilds the lot and the next shift runs on the new site", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openTitle(page);
  await page.getByText("More ways to play", { exact: true }).click();
  await page.getByRole("button", { name: "Solo run (online)" }).click();
  await expect(page.locator(".run-card")).toBeVisible({ timeout: 30000 });
  await expect.poll(async () => (await live(page)).engine, { timeout: 20000 }).toBe("motel");

  await page.getByRole("button", { name: "Switch site" }).click();
  await expect.poll(async () => (await live(page)).next, { timeout: 30000 }).toBe("drivein");
  await expect(page.locator(".site-name")).toHaveText("Starlite Drive-In");
  // the engine follows the room onto the other site (the lot behind the panel)
  await expect.poll(async () => (await live(page)).engine, { timeout: 30000 }).toBe("drivein");

  await page.getByRole("button", { name: "Clock in" }).click();
  await expect(page.locator(".briefing")).toBeVisible({ timeout: 30000 });
  await expect(page.locator(".briefing h1")).toContainText("STARLITE DRIVE-IN");
  await expect(page.locator(".briefing-hide").first()).toContainText("wagon on the field");

  // the shift itself plays on the drive-in: every dealt item sits on a
  // drive-in spawn point (the list is mirrored here so the check stays
  // independent of the app bundle)
  await expect(page.locator(".timer")).toBeVisible({ timeout: 60000 });
  const driveInSpawns: [number, number][] = [
    [-0.5, -13.5], [2.5, -10.5], [3.2, -14.8], [6.5, -14.8], [9.8, -11], [5.4, -9.3], [14.5, -13.5], [15.2, -9.6],
    [13.4, -10.4], [5, -18], [11, -18], [-0.8, -16.9], [0.5, -21.5], [3.5, -22.4], [6.4, -21.2], [9.8, -21.5],
    [12.6, -21.2], [16.8, -21], [-21.5, -6.8], [-11.6, -3.9], [-18.5, -14], [-30, -5], [-27, -20.5], [4.9, -5.9],
    [12.6, -5.9], [26, -21], [30, -20], [26, -17.5], [20, 8], [30, 9], [19, 22.5], [31, 23.5], [-28, -24.4], [-14, -24.4],
    [8, -22.3], [15, -21.3], [1.5, -21.9],
  ];
  const offSite = await page.evaluate((spawns) => {
    const items = [...((window as any).__laststop.net.state.items as Map<string, { x: number; z: number; defId: string }>).values()];
    return items
      .filter((it) => !spawns.some(([sx, sz]) => Math.hypot(sx - it.x, sz - it.z) < 0.6))
      .map((it) => it.defId);
  }, driveInSpawns);
  expect(offSite).toEqual([]);
  expect((await live(page)).engine).toBe("drivein");
  expect(errors).toEqual([]);
}, 180000);

test("a co-op crew room keeps ready-up, the start gate and the site switch", async ({ page }) => {
  await openTitle(page);
  await page.getByRole("button", { name: "Start a new shift" }).click();
  await page.locator(".invite .code").waitFor({ timeout: 30000 });
  await expect(page.getByRole("button", { name: "Ready up" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Start the shift/ })).toBeVisible();
  await expect(page.locator(".run-card")).toHaveCount(0);
  await expect(page.locator(".roster .empty")).toHaveCount(3);
  await expect(page.locator(".site-name")).toHaveText("Pale Lantern Motel");
  await expect.poll(async () => (await live(page)).solo, { timeout: 15000 }).toBe(false);

  await page.getByRole("button", { name: "Switch site" }).click();
  await expect.poll(async () => (await live(page)).next, { timeout: 30000 }).toBe("drivein");
  await expect(page.locator(".site-name")).toHaveText("Starlite Drive-In");
  await expect.poll(async () => (await live(page)).engine, { timeout: 30000 }).toBe("drivein");
}, 150000);
