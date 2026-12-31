import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { APPS as ALL } from "../../apps/preview.ts";

test("every page of the site knows only the apps that weren't left out", async (t) => {
  registerHooks({
    load(url, context, next) {
      if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
      const file = next(url, context);
      if (!url.includes("/shell.ts?")) return file;
      // Vite puts it there.
      return { ...file, source: `import.meta.env = ${JSON.stringify(Object.fromEntries(new URL(url).searchParams))}; ${Buffer.from(file.source as Uint8Array)}` };
    },
  });
  const led: string[][] = [];
  const mocked = (path: string, namedExports = {}) => t.mock.module(new URL(path, import.meta.url).href, { namedExports });
  mocked("./prompt.ts");
  mocked("./pulse.ts", { isTestnet() {}, onBlock() {}, onSession() {} });
  mocked("./absent.ts", { lead: (_page: object, apps: object) => led.push(Object.keys(apps)) });
  Object.assign(globalThis, {
    location: { pathname: "/", hash: "" }, addEventListener() {},
    document: { querySelector: () => ({}), querySelectorAll: () => [], createElement: () => ({}), getElementById: () => null },
  });
  const known = async (env: string): Promise<string[]> => Object.keys((await import(`./shell.ts?${env}`)).APPS).sort();
  const all = ALL.map(([name]) => name).sort();
  assert.deepEqual(await known("MODE=test"), all);
  assert.deepEqual(await known("VITE_LEFT_OUT=site,dice,tapline"), all.filter((name) => !["dice", "tapline"].includes(name)));
  assert.deepEqual(led.map((names) => names.length), [11, 9]);
});
