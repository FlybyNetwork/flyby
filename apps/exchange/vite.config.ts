import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [
    {
      name: "preview-picture",
      // Link previews need the picture's full address.
      transformIndexHtml: (html) =>
        html.replace('content="/social.png"', `content="${loadEnv(mode, import.meta.dirname, "VITE_").VITE_EXCHANGE ?? ""}/social.png"`),
    },
  ],
}));
