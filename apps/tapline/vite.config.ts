import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";

const page = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => {
  /** Where this site is served from; link previews need the picture's full address. */
  const { VITE_TAPLINE = "" } = loadEnv(mode, page("."), "VITE_");
  return {
    build: {
      rolldownOptions: {
        input: ["index.html", "play/index.html", "odds/index.html", "fair-play/index.html"].map(page),
      },
    },
    plugins: [
      {
        name: "preview-picture",
        transformIndexHtml: (html) => html.replaceAll('content="/social.png"', `content="${VITE_TAPLINE}/social.png"`),
      },
    ],
  };
});
