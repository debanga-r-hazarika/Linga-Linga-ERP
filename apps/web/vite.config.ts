import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function preloadLatinFonts(): Plugin {
  return {
    name: "preload-latin-fonts",
    transformIndexHtml(html, context) {
      const bundle = context.bundle;
      if (!bundle) return html;
      const tags = Object.keys(bundle)
        .filter((file) =>
          /assets\/(instrument-sans-latin-wght-normal|instrument-serif-latin-400-normal).*\.woff2$/.test(
            file,
          ),
        )
        .sort()
        .map((file) => ({
          tag: "link",
          attrs: {
            rel: "preload",
            as: "font",
            type: "font/woff2",
            crossorigin: "",
            href: "/" + file,
          },
          injectTo: "head" as const,
        }));
      return tags;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), preloadLatinFonts()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll("\\", "/");
          if (normalized.includes("/node_modules/lucide-react/"))
            return "icons";
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/react-router/") ||
            normalized.includes("/node_modules/@tanstack/react-query/")
          ) {
            return "vendor";
          }
          return undefined;
        },
      },
    },
  },
  server: { proxy: { "/api": "http://127.0.0.1:3001" } },
  preview: { proxy: { "/api": "http://127.0.0.1:3001" } },
});
