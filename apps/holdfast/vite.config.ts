import { cpSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import { license, pictured, preview } from "../preview.ts";

/** The game's own page, built elsewhere: the models in it may be played with, but not handed out as files. */
const PAGE = join(import.meta.dirname, "game", "page");
const TYPES: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".woff2": "font/woff2",
};

let at: string | undefined;
const game: Plugin = {
  name: "game",
  configResolved({ env }) {
    at = env.VITE_HOLDFAST;
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const path = new URL(req.url ?? "/", "http://here").pathname;
      const file = join(PAGE, path === "/" ? "index.html" : decodeURIComponent(path));
      // The host says which arena is open.
      if (path === "/game.json" || !file.startsWith(PAGE + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return next();
      res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      res.end(readFileSync(file));
    });
  },
  writeBundle({ dir }) {
    if (!existsSync(PAGE)) return;
    // The page has a list of its own.
    const list = join(dir!, license.fileName), ours = readFileSync(list, "utf8");
    cpSync(PAGE, dir!, { recursive: true, filter: (file) => !file.endsWith("game.json") });
    const page = join(dir!, "index.html");
    writeFileSync(page, pictured(readFileSync(page, "utf8"), at));
    writeFileSync(list, `${readFileSync(join(PAGE, license.fileName), "utf8")}\n${ours}`);
  },
};

const open = preview("VITE_HOLDFAST", ["index.html", "about/index.html"]);
export default defineConfig(async (how) => mergeConfig(await open(how), { plugins: [game] }));
