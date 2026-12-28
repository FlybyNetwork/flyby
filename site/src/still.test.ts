import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const asked = Object.assign(new EventTarget(), { matches: false });
Object.assign(globalThis, { matchMedia: () => asked });
const { still } = await import("./still.ts");

test("pictures stand still once Pause is pressed or the system asks for it, and whoever draws hears of both", () => {
  let heard = 0;
  still.addEventListener("change", () => heard++);
  assert.equal(still.matches, false);
  still.isPaused = true;
  assert.deepEqual([still.matches, heard], [true, 1]);
  still.isPaused = false;
  assert.deepEqual([still.matches, heard], [false, 2]);
  asked.matches = true;
  asked.dispatchEvent(new Event("change"));
  assert.deepEqual([still.matches, heard], [true, 3]);
});

test("all that moves by itself on the home page listens to its Pause button", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of ["home.ts", "clips.ts", "motion.ts", "prompt.ts"]) {
    assert.match(read(`./${file}`), /import \{ still \} from "\.\/still\.ts"/, file);
    assert.doesNotMatch(read(`./${file}`), /prefers-reduced-motion/, file);
  }
  assert.match(read("../index.html"), /<button id="pause" type="button">Pause<\/button>/);
});
