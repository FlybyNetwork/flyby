import { defineConfig, loadEnv } from "vite";

/** Vite serves everything in this repository to who knows the path, and the folders called data hold keys. */
export const server = { fs: { deny: [".env", ".env.*", "*.{crt,pem,key}", "**/.git/**", "**/data/**", "**/keys.json"] } };

/** A page carries code and fonts of others, whose licences have to go along. */
export const license = { fileName: "licenses.txt" };

/** Link previews need the picture's full address. */
export const pictured = (html: string, at = "") => html.replace(/content="(\/social\.\w+)"/, `content="${at}$1"`);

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
          return pictured(html, names[at]).replaceAll("http://localhost:5172", names.VITE_FLYBY ?? "http://localhost:5172");
        },
      },
    ],
  }));
