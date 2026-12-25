import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import { preview } from "../preview.ts";

/** The game's own page, built elsewhere: the models in it may be played with, but not handed out as files. */
const PAGE = join(import.meta.dirname, "game", "page");
const TYPES: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".woff2": "font/woff2",
};

const game: Plugin = {
  name: "game",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const path = new URL(req.url ?? "/", "http://here").pathname;
      const file = join(PAGE, path === "/" ? "index.html" : decodeURIComponent(path));
      if (!file.startsWith(PAGE + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return next();
      res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      res.end(readFileSync(file));
    });
  },
  writeBundle({ dir }) {
    if (existsSync(PAGE)) cpSync(PAGE, dir!, { recursive: true });
  },
};

const open = preview("VITE_HOLDFAST", ["index.html", "about/index.html"]);
export default defineConfig(async (how) => mergeConfig(await open(how), { plugins: [game] }));
