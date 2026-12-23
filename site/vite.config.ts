import { defineConfig } from "vite";
import { FOOTER, HEADER } from "./src/frame.ts";

const page = (path: string) => new URL(path, import.meta.url).pathname;

export default defineConfig({
  plugins: [
    {
      name: "frame",
      transformIndexHtml: (html) =>
        html.replace("<body>", `<body>${HEADER}`).replace("</main>", `</main>${FOOTER}`),
    },
  ],
  build: {
    rollupOptions: {
      input: ["index", "docs/index", "explorer/index", "security/index", "404"].map(
        (name) => page(`${name}.html`),
      ),
    },
  },
});
