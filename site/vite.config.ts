import { defineConfig, loadEnv } from "vite";
import { FOOTER, HEADER } from "./src/frame.ts";

const page = (path: string) => new URL(path, import.meta.url).pathname;

export default defineConfig(({ mode }) => ({
  plugins: [
    {
      name: "frame",
      transformIndexHtml: (html) =>
        html
          .replace("<body>", `<body>${HEADER}`)
          .replace("</main>", `</main>${FOOTER}`)
          // Link previews need the picture's full address.
          .replace('content="/og.png"', `content="${loadEnv(mode, page("."), "VITE_").VITE_FLYBY ?? ""}/og.png"`),
    },
  ],
  build: {
    rollupOptions: {
      input: ["index", "docs/index", "docs/first-app/index", "explorer/index", "security/index", "404"]
        .map((name) => page(`${name}.html`)),
    },
  },
}));
