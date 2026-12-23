import { defineConfig, loadEnv } from "vite";

/** An app's build settings. `at` names the variable with its public address. */
export const preview = (at: string, pages = ["index.html"]) =>
  defineConfig(({ mode }) => ({
    build: { rolldownOptions: { input: pages } },
    plugins: [
      {
        name: "addresses",
        transformIndexHtml: (html) => {
          const names = loadEnv(mode, process.cwd(), "VITE_");
          return html
            // Link previews need the picture's full address.
            .replace('content="/social.png"', `content="${names[at] ?? ""}/social.png"`)
            .replaceAll("http://localhost:5172", names.VITE_FLYBY ?? "http://localhost:5172");
        },
      },
    ],
  }));
