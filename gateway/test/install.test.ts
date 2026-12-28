import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { NETWORKS } from "@flyby/sdk";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { THRUPUT } from "../src/version.ts";
import { registered } from "./registered.ts";

/** A copy of the repository with only these in it, as .tools is looked for beside them. */
function folder(t: TestContext, ...names: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [src, bin] = [join(dir, "gateway/src"), join(dir, "bin")];
  for (const one of [src, bin]) mkdirSync(one, { recursive: true });
  for (const name of ["install.ts", "version.ts", ...names]) cpSync(new URL(`../src/${name}`, import.meta.url), join(src, name));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  return { dir, bin };
}

test("the engine is installed once, and without Rust it says what to do", (t) => {
  const { dir, bin } = folder(t);
  writeFileSync(join(dir, "run.ts"), 'import { installEngine } from "./gateway/src/install.ts"; try { installEngine(console.log, ", or not"); } catch (e) { console.log((e as Error).message); }');
  const run = (FLYBY_ENGINE = "") => spawnSync(process.execPath, ["run.ts"], { cwd: dir, encoding: "utf8", env: { PATH: bin, FLYBY_ENGINE } }).stdout;

  assert.equal(run(), "Install Rust first (https://rustup.rs), or not.\n");
  // It is given `--root .tools` last, and puts the engine there.
  writeFileSync(join(bin, "cargo"), `#!/bin/sh
[ "$1" = --version ] && exit
echo "cargo $1 $2 $4"
for to; do :; done
/bin/mkdir -p "$to/bin"
printf '#!/bin/sh\\necho "thruput ${THRUPUT} (test)"\\n' > "$to/bin/thruput"
/bin/chmod +x "$to/bin/thruput"
`, { mode: 0o755 });
  assert.match(run("elsewhere"), /^FLYBY_ENGINE names .*elsewhere, which has no thruput/);
  assert.equal(run(), `Installing Thruput ${THRUPUT}. This takes a few minutes, once.\ncargo install thruput ${THRUPUT}\n`);
  assert.equal(run(), "");
});

/** A cargo that never gets there, and gives the pid that it runs as. */
function endlessCargo(dir: string, bin: string) {
  const pid = join(dir, "pid");
  writeFileSync(join(bin, "cargo"), `#!/bin/sh\n[ "$1" = --version ] && exit\necho $$ > "${pid}"\nexec /bin/sleep 60\n`, { mode: 0o755 });
  return async () => {
    for (let i = 0; !existsSync(pid) || !readFileSync(pid, "utf8"); i++) {
      assert(i < 400, "it was never asked");
      await sleep(50);
    }
    const is = Number(readFileSync(pid, "utf8"));
    rmSync(pid);
    return is;
  };
}

test("an install isn't begun after a stop", async (t) => {
  const { dir, bin } = folder(t);
  writeFileSync(join(bin, "cargo"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(dir, "run.ts"), 'import { installUntil } from "./gateway/src/install.ts"; await installUntil(AbortSignal.abort(), console.log).catch((e) => console.log(e.name));');
  assert.equal(spawnSync(process.execPath, ["run.ts"], { cwd: dir, encoding: "utf8", env: { PATH: bin } }).stdout, "AbortError\n");
});

test("a witness that is stopped during the install says so, and leaves nothing behind", async (t) => {
  const { dir, bin } = folder(t);
  const root = join(import.meta.dirname, "../..");
  cpSync(join(root, "gateway/src"), join(dir, "gateway/src"), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  const hub = StrKey.encodeContract(Buffer.alloc(32, 1));
  const none = "11111111111111111111111111111111";
  const status = { network: NETWORKS.testnet, hub, operator: 1, account: none, port: none, tasks: none, random: none, keys: none, tokens: [], block: 5000 };
  const answers = async (answer: (asked: string) => unknown) => {
    const server = createServer(async (request, response) => void response.end(JSON.stringify(await answer(await text(request)))));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  };
  const [session, stellar] = await Promise.all([answers(() => status), answers(registered(hub))]);
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data/session.json"), JSON.stringify({ ...status, signer: Keypair.random().publicKey(), code: {} }));
  const asked = endlessCargo(dir, bin);
  for (const [signal, isAll] of [["SIGTERM", false], ["SIGINT", true]] as const) {
    const child = spawn(process.execPath, ["gateway/src/witness-main.ts", "--session", session, "--to", "4000", "--dir", "data", "--port", "9776", "--rpc", stellar],
      { cwd: dir, detached: true, stdio: ["ignore", "pipe", "ignore"], env: { PATH: `${bin}:/usr/bin:/bin`, FLYBY_ENGINE: "" } });
    t.after(() => child.kill("SIGKILL"));
    const said = text(child.stdout);
    const code = once(child, "exit").then(([code]) => code);
    const cargo = await asked();
    // A terminal tells all of them.
    process.kill(isAll ? -child.pid! : child.pid!, signal);
    assert.equal(await Promise.race([code, sleep(10_000, "still running", { ref: false })]), 21);
    assert.match(await said, /Installing Thruput .*\n(.*\n)*.*COULDN'T CHECK: It was stopped before block 4,000 was done\. The same command goes on from here\n$/);
    const isThere = () => {
      try {
        return process.kill(cargo, 0);
      } catch {
        return false;
      }
    };
    for (let i = 0; isThere(); i++) {
      assert(i < 100, "cargo still runs");
      await sleep(50);
    }
  }
});

test("a witness without the packages says what to do", (t) => {
  const { dir } = folder(t, "witness-main.ts", "verdict.ts");
  const { status, stdout } = spawnSync(process.execPath, ["gateway/src/witness-main.ts", "--session", "http://127.0.0.1:1"], { cwd: dir, encoding: "utf8" });
  assert.equal(status, 21);
  assert.match(stdout, /COULDN'T CHECK: Its packages are missing\. Run `npm ci`/);
});
