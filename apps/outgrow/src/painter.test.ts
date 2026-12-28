import assert from "node:assert/strict";
import { test } from "node:test";
import { radius, SEATS, STAKE } from "./rules.ts";

test("a cell that can eat this player's biggest one stands out, and says its worth also on a phone", async () => {
  const outlines: string[] = [];
  let written: string[] = [];
  let path = 0;
  const pen: Record<string, unknown> = {
    createPattern: () => ({ setTransform() {} }),
    beginPath: () => void (path = 0),
    arc: (_x: number, _y: number, r: number) => void (path = r),
    stroke: () => path && outlines.push(`${Math.round(path)} ${pen.strokeStyle}`),
    fillText: (text: string) => written.push(text),
  };
  const context = new Proxy(pen, { get: (all, name: string) => all[name] ?? (() => {}), set: (all, name: string, value) => ((all[name] = value), true) });
  const canvas = () => ({ clientWidth: 390, clientHeight: 844, width: 0, height: 0, getContext: () => context });
  Object.assign(globalThis, { document: { createElement: canvas }, devicePixelRatio: 2, addEventListener() {}, ResizeObserver: class { observe() {} } });
  const { Painter } = await import("./painter.ts");
  const painter = new Painter(canvas() as unknown as HTMLCanvasElement);
  assert.equal(painter["fills"].length, SEATS);
  painter.look({ x: 0, y: 0 }, radius(STAKE), 0);
  const cell = (seat: number, worth: number, safe = false) => ({ id: seat * 8, seat, worth, radius: radius(worth), at: { x: seat * 10, y: 0 }, safe, apart: 0 });
  const draw = (hot: number | undefined, ...pieces: object[]) => {
    outlines.length = written.length = 0;
    painter.draw({ pieces, viruses: [], shots: [], dots: [], swallowed: [] } as never, { hot, side: 1e6, worth: (p: { worth: number }) => String(p.worth / STAKE) } as never);
    return outlines;
  };
  const line = (worth: number, color: string) => `${Math.round(radius(worth))} ${color}`;
  const [BRIGHT, GREY] = ["#f7f8f8", "#8a8f98"];
  // Of this player's two the bigger one counts.
  const mine = [cell(0, 0.8 * STAKE), cell(0, 0.2 * STAKE)];
  const seen = draw(0, ...mine, cell(1, STAKE), cell(2, 0.99 * STAKE), cell(3, 1.2 * STAKE, true));
  assert(seen.includes(line(STAKE, BRIGHT)), "by a quarter");
  assert(seen.includes(line(0.99 * STAKE, GREY)));
  assert(seen.includes(line(1.2 * STAKE, GREY)), "one that is safe eats nobody yet");
  assert.deepEqual(written.filter((text) => /\d/.test(text)).sort(), ["0.8", "0.99", "1", "1.2"]);
  assert(draw(0, cell(0, STAKE, true), cell(1, 3 * STAKE)).every((one) => !one.includes(BRIGHT)), "nobody eats who is safe");
  assert(draw(undefined, ...mine, cell(1, 3 * STAKE)).every((one) => !one.includes(BRIGHT)), "who only watches is nobody's food");
});
