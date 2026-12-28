import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import { named } from "../apps/cell.ts";
import { license, server } from "../apps/preview.ts";
import { FILE, pack } from "../sdk/pack.ts";
import { FOOTER, HEADER, PREVIEW } from "./src/frame.ts";
import { dress, PAGES, searchable } from "./src/manual.ts";

const page = (path: string) => new URL(path, import.meta.url).pathname;
const MAIN = ["", "fly/", "use/", "apps/", "explorer/", "status/", "security/", "prices/"];
const SEARCH = "virtual:search";

export default defineConfig(({ mode }) => ({
  server,
  plugins: [
    {
      name: "docs",
      transformIndexHtml: { order: "pre", handler: (html, { path }) => dress(path.replace(/index\.html$/, ""), html) },
      resolveId: (id) => (id === SEARCH ? `\0${SEARCH}` : undefined),
      load: (id) => (id === `\0${SEARCH}` ? `export default ${JSON.stringify(searchable())}` : undefined),
    },
    {
      name: "found",
      // How search engines find the pages, and agents the guide: https://github.com/cloudflare/agent-skills-discovery-rfc
      generateBundle() {
        const guide = readFileSync(page("./public/skill.md"));
        const [, name, description] = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(guide.toString())!;
        const digest = `sha256:${createHash("sha256").update(guide).digest("hex")}`;
        const skills = [{ name, type: "skill-md", description, url: "/skill.md", digest }];
        const emit = (fileName: string, source: string) => this.emitFile({ type: "asset", fileName, source });
        emit(".well-known/agent-skills/index.json", JSON.stringify({ $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills }, null, 2));
        const urls = [...MAIN, ...PAGES.map(({ path }) => path.slice(1))].map((path) => `<url><loc>https://flyby.network/${path}</loc></url>`);
        emit("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`);
      },
    },
    {
      name: "sdk",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: FILE, source: pack() });
      },
    },
    {
      name: "styles",
      // Linked in the head, so that no page shows for a moment without them.
      transformIndexHtml: { order: "pre", handler: (html) => html.replace("</head>", `  <meta name="color-scheme" content="dark" />\n    <link rel="describedby" type="text/plain" href="/llms.txt" />\n    <link rel="stylesheet" href="/src/style.css" />\n  </head>`) },
    },
    {
      name: "frame",
      transformIndexHtml: (html) =>
        named(html)
          .replace("<body>", `<body>${HEADER}`)
          .replace("</main>", `</main>${FOOTER}`)
          // Link previews need the picture's full address.
          .replace(
            '<meta property="og:image" content="/og.png" />',
            `<meta property="og:image" content="${loadEnv(mode, page("."), "VITE_").VITE_FLYBY ?? ""}/og.png" />\n    ${PREVIEW}`,
          ),
    },
  ],
  build: {
    license,
    rollupOptions: {
      input: [
        page("404.html"),
        ...MAIN.map((path) => page(`${path}index.html`)),
        ...PAGES.map(({ path }) => page(`.${path}index.html`)),
      ],
    },
  },
}));
