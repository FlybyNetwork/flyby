import { defineConfig, loadEnv } from "vite";
import { license, server } from "../apps/preview.ts";
import { FOOTER, HEADER, PREVIEW } from "./src/frame.ts";
import { dress, PAGES, searchable } from "./src/manual.ts";

const page = (path: string) => new URL(path, import.meta.url).pathname;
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
      name: "frame",
      transformIndexHtml: (html) =>
        html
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
        ...["index", "fly/index", "use/index", "apps/index", "explorer/index", "status/index", "security/index", "prices/index", "404"].map((name) => page(`${name}.html`)),
        ...PAGES.map(({ path }) => page(`.${path}index.html`)),
      ],
    },
  },
}));
