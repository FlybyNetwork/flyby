import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isFileServingAllowed, resolveConfig } from "vite";

const root = join(import.meta.dirname, "..");
const pages = ["site", ...readdirSync(join(root, "apps")).map((name) => `apps/${name}`)].filter((at) => existsSync(join(root, at, "vite.config.ts")));

test("no page's server hands out keys", async () => {
  assert(pages.length > 8);
  for (const at of pages) {
    const config = await resolveConfig({ root: join(root, at), configFile: join(root, at, "vite.config.ts"), logLevel: "silent" }, "serve");
    const served = (file: string) => isFileServingAllowed(config, `/@fs${join(root, file)}`);
    for (const file of ["gateway/data/testnet/keys.json", "gateway/data/local/chain/groundhog-faucet.key", `${at}/data/local/app.json`, ".env", "live/server.pem", ".git/config"]) {
      assert(!served(file), `${at} serves ${file}`);
    }
    assert(served("sdk/src/index.ts") && served(`${at}/index.html`), at);
  }
});
