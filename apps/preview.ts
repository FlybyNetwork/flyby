import { join } from "node:path";
import { defineConfig, loadEnv, normalizePath } from "vite";
import { CELL, named } from "./cell.ts";

const root = normalizePath(join(import.meta.dirname, ".."));
/** Vite serves everything in this repository to who knows the path, and the folders called data hold keys. One above it, such as a disk's, is fine. */
export const server = { fs: { allow: [root], deny: [".env", ".env.*", "*.{crt,pem,key}", "**/.git/**", `${root.replace(/[\\$^*+?()[\]{}|!@]/g, "\\$&")}/**/data/**`, "**/keys.json"] } };

/** A page carries code and fonts of others, whose licences have to go along. */
export const license = { fileName: "licenses.txt" };

/** Link previews need the picture's full address. */
export const pictured = (html: string, at = "") => html.replace(/content="(\/social\.\w+)"/, `content="${at}$1"`);

/** In the order of the site's own list: each app's foot leads to the one after it, and the last one's to the first. */
export const APPS: [name: string, title: string, port: number][] = [
  ["tapline", "Tapline", 5173],
  ["holdfast", "Holdfast", 5181],
  ["budget", "Budget", 5179],
  ["stream", "Stream", 5171],
  ["exchange", "Exchange", 5175],
  ["auction", "Sealed bids", 5177],
  ["engulf", CELL, 5184],
  ["predict", "Up or down", 5178],
  ["roulette", "Roulette", 5182],
  ["coinflip", "Coin flip", 5183],
  ["dice", "Dice", 5176],
];
const BUILT = '<a href="http://localhost:5172">Built on Flyby</a>';
const LOOK = `<style>
      :is(nav, footer):has(> .flyby) { flex-wrap: wrap; }
      .flyby { display: flex; justify-content: flex-end; gap: 1.5em; margin-left: auto; font-size: 0.8125rem; color: var(--soft, var(--faint)); }
      nav > .flyby { padding-right: 1rem; }
      .flyby a { margin: 0; padding: 0; line-height: 2.75rem; white-space: nowrap; color: inherit; text-decoration: none; }
      .flyby a:hover { text-decoration: underline; }
    </style>`;

/** Puts the next app beside the link to Flyby. An app that is not ours has none. */
export function footed(html: string, at: string, names: Record<string, string> = {}) {
  const i = APPS.findIndex(([name]) => at === `VITE_${name.toUpperCase()}`);
  if (i < 0 || !html.includes(BUILT)) return html;
  const [name, title, port] = APPS[(i + 1) % APPS.length]!;
  const next = names[`VITE_${name.toUpperCase()}`] ?? `http://localhost:${port}`;
  return html.replace(BUILT, `<span class="flyby">${BUILT} <a href="${next}">Next app: ${title}</a></span>`).replace("</head>", `  ${LOOK}
  </head>`);
}

/** An app's build settings. `at` names the variable with its public address. */
export const preview = (at: string, pages = ["index.html"]) =>
  defineConfig(({ mode }) => ({
    server,
    build: { license, rolldownOptions: { input: pages } },
    plugins: [
      {
        name: "addresses",
        transformIndexHtml: (html) => {
          const names = loadEnv(mode, process.cwd(), "VITE_");
          return footed(pictured(named(html), names[at]), at, names).replaceAll("http://localhost:5172", names.VITE_FLYBY ?? "http://localhost:5172");
        },
      },
    ],
  }));
