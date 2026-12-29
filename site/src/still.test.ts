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
  const files = new Map<string, string>();
  const read = (url: URL) => {
    if (files.has(url.href)) return;
    const text = readFileSync(url, "utf8");
    files.set(url.href, text);
    for (const [, path] of text.matchAll(/^(?:import|export) (?:.* from )?"(\.{1,2}\/.*\.ts)";/gm)) read(new URL(path!, url));
  };
  read(new URL("./home.ts", import.meta.url));
  let moving = 0;
  for (const [url, text] of files) {
    if (url.endsWith("/still.ts")) continue;
    assert.doesNotMatch(text, /prefers-reduced-motion/, url);
    if (!/requestAnimationFrame|\.play\(|\.placeholder = /.test(text)) continue;
    moving++;
    assert.match(text, /import \{ still \} from "\.\/still\.ts"/, url);
  }
  assert(moving >= 5, `only ${moving} found`);
  assert.match(files.get(new URL("./home.ts", import.meta.url).href)!, /if \(visible && !document\.hidden && !rests\(\)\)/, "nor does the price go on");
  assert.match(readFileSync(new URL("./style.css", import.meta.url), "utf8"), /#pause:not\(\.paused\) \{ display: none; \}/, "whoever paused can always go on");
  assert.match(readFileSync(new URL("../index.html", import.meta.url), "utf8"), /<button id="pause" type="button">Pause<\/button>/);
});
