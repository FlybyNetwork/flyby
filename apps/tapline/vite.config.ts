import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import { license, server } from "../preview.ts";

const page = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => {
  /** Where the sites are served from; link previews need the picture's full address. */
  const { VITE_TAPLINE = "", VITE_FLYBY = "http://localhost:5172" } = loadEnv(mode, page("."), "VITE_");
  return {
    server,
    build: {
      license,
      rolldownOptions: {
        input: ["index.html", "about/index.html", "play/index.html", "odds/index.html", "fair-play/index.html"].map(page),
      },
    },
    plugins: [
      {
        name: "addresses",
        transformIndexHtml: (html) =>
          html
            .replaceAll('content="/social.png"', `content="${VITE_TAPLINE}/social.png"`)
            .replaceAll("http://localhost:5172", VITE_FLYBY),
      },
    ],
  };
});
