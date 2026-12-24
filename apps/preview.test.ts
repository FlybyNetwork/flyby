import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { build, isFileServingAllowed, resolveConfig, type Rolldown } from "vite";
import { license } from "./preview.ts";

const root = join(import.meta.dirname, "..");
const pages = ["site", ...readdirSync(join(root, "apps")).map((name) => `apps/${name}`)].filter((at) => existsSync(join(root, at, "vite.config.ts")));

test("no page's server hands out keys, and each is built with the licences of what is in it", async () => {
  assert(pages.length > 8);
  for (const at of pages) {
    const config = await resolveConfig({ root: join(root, at), configFile: join(root, at, "vite.config.ts"), logLevel: "silent" }, "serve");
    const served = (file: string) => isFileServingAllowed(config, `/@fs${join(root, file)}`);
    for (const file of ["gateway/data/testnet/keys.json", "gateway/data/local/chain/groundhog-faucet.key", `${at}/data/local/app.json`, ".env", "live/server.pem", ".git/config"]) {
      assert(!served(file), `${at} serves ${file}`);
    }
    assert(served("sdk/src/index.ts") && served(`${at}/index.html`), at);
    assert.deepEqual(config.build.license, license, at);
  }
});

test("what lets people use a wallet or a passkey brings no GPL code along", async () => {
  const { output } = (await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, license: { fileName: "all.json" }, rolldownOptions: { input: ["wallet.ts", "passkey.ts"].map((file) => join(import.meta.dirname, file)), preserveEntrySignatures: "strict" } },
  })) as Rolldown.RolldownOutput;
  const list = output.find((file) => file.fileName === "all.json") as Rolldown.OutputAsset;
  const licenses: { name: string; identifier?: string }[] = JSON.parse(String(list.source));
  assert(licenses.some(({ name }) => name === "@creit.tech/stellar-wallets-kit") && licenses.some(({ name }) => name === "smart-account-kit"));
  assert.deepEqual(licenses.filter(({ identifier }) => identifier?.includes("GPL")), []);
});
