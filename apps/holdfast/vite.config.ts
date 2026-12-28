import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import { license, preview } from "../preview.ts";
import { notices } from "./page/notices.ts";

/** Models, moves and sounds that were bought: they may be played with, but not handed out as files, so git does not carry them. */
const bought = join(import.meta.dirname, "game/page"), has = existsSync(join(bought, "packs/index.json"));
/** Without them, plain shapes from page/stand-ins.ts take their places. */
const FILES = has ? bought : join(import.meta.dirname, "game/stand-ins");
if (!has) {
  execFileSync(process.execPath, [join(import.meta.dirname, "page/stand-ins.ts"), FILES], { stdio: ["ignore", "ignore", "inherit"] });
  console.log("Holdfast: apps/holdfast/game/page is not here, so plain shapes stand in for the soldiers, the gun and their sounds.");
}
const PARTS = has ? ["packs", "audio/packs", "textures/holes.webp", "textures/groundfx.webp"] : readdirSync(FILES);

/** What the page expects of each pack, so that one of another build is refused. */
interface Pack { path: string; entries: { id: string }[] }
const packs: Pack[] = has ? JSON.parse(readFileSync(join(bought, "packs/index.json"), "utf8")).packages : [];
const pin = Object.fromEntries(packs.map((pack) => [pack.path.replace(/^packs\/|-[0-9a-f]{16}\.hfp$/g, ""), {
  digest: createHash("sha256").update(JSON.stringify(pack)).digest("hex"),
  needs: {},
  entries: pack.entries.map(({ id }) => id),
}]));

/** The hit shapes of a climbing body as the bought moves pose it, which come with those. */
const climbs = join(bought, "packs/climbs.json");

const made: Record<string, string> = {
  "virtual:climbs": `export default ${has && existsSync(climbs) ? readFileSync(climbs, "utf8") : "[]"};`,
  "virtual:packs": `export const standIns = ${!has};\nexport const packs = ${JSON.stringify(packs.map(({ path }) => `/${path}`))};\nexport default ${JSON.stringify(pin)};`,
  "virtual:notices": `export default ${JSON.stringify(notices)};`,
};

let release = "";
const game: Plugin = {
  name: "game",
  config: () => ({ define: { __THREE_DEVTOOLS__: "undefined" } }),
  resolveId: (id) => (id in made ? `\0${id}` : undefined),
  load: (id) => made[id.slice(1)],
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://here").pathname).slice(1), file = join(FILES, path);
      if (!PARTS.some((part) => path === part || path.startsWith(`${part}/`)) || !file.startsWith(FILES + sep)) return next();
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return next();
      res.setHeader("content-type", extname(file) === ".json" ? "application/json" : extname(file) === ".webp" ? "image/webp" : "application/octet-stream");
      res.end(readFileSync(file));
    });
  },
  transformIndexHtml: {
    order: "post",
    // A page from before an update finds another name at /release.json, and loads itself afresh.
    handler(html, { path, bundle }) {
      if (!bundle || path !== "/index.html") return;
      release = createHash("sha256").update(html).digest("hex").slice(0, 12);
      return [{ tag: "meta", attrs: { name: "holdfast-release", content: release } }];
    },
  },
  writeBundle({ dir }) {
    for (const part of PARTS) if (existsSync(join(FILES, part))) cpSync(join(FILES, part), join(dir!, part), { recursive: true });
    writeFileSync(join(dir!, "release.json"), JSON.stringify({ release }));
    const list = join(dir!, license.fileName);
    const due = notices.map(({ title, licence, text }) => `## ${title} - ${licence}\n\n${text}\n`);
    writeFileSync(list, `${readFileSync(list, "utf8")}\n${due.join("\n")}`);
  },
};

const open = preview("VITE_HOLDFAST", ["index.html", "about/index.html"]);
export default defineConfig(async (how) => mergeConfig(await open(how), { plugins: [game], test: { testTimeout: 60_000 } }));
