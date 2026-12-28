import { afterEach, expect, it, vi } from "vitest";
import { gameFilm } from "./film.ts";

const page = (o: { calm?: boolean; saves?: boolean; plays?: boolean; loaded?: boolean }) => {
  const film = Object.assign(new EventTarget(), {
    controls: false,
    setAttribute() {},
    play: vi.fn(() => (o.plays === false ? Promise.reject(new Error("NotAllowedError")) : Promise.resolve())),
  });
  const loads: (() => void)[] = [];
  vi.stubGlobal("document", { readyState: o.loaded === false ? "interactive" : "complete", createElement: () => film });
  vi.stubGlobal("matchMedia", () => ({ matches: !!o.calm }));
  vi.stubGlobal("navigator", { connection: { saveData: !!o.saves } });
  vi.stubGlobal("addEventListener", (_: string, f: () => void) => loads.push(f));
  return { film, loads, made: gameFilm() };
};
const settle = () => new Promise((done) => setTimeout(done, 5));
afterEach(() => void vi.unstubAllGlobals());

it("the film of the game runs without a sound, over and over, once the page has loaded", async () => {
  const { film, loads, made } = page({ loaded: false });
  expect(made).toMatchObject({ muted: true, loop: true, playsInline: true, preload: "none", poster: expect.stringContaining("holdfast.jpg"), src: expect.stringContaining("holdfast.mp4") });
  await settle();
  expect(film.play).not.toHaveBeenCalled();
  loads[0]!();
  await settle();
  expect([film.play.mock.calls.length, film.controls]).toEqual([1, false]);
});

it("it waits for a press where less motion or data is asked for, or the browser lets none run by itself", async () => {
  for (const how of [{ calm: true }, { saves: true }, { plays: false }]) {
    const { film } = page(how);
    await settle();
    expect([film.play.mock.calls.length, film.controls]).toEqual([how.plays === false ? 1 : 0, true]);
  }
});
