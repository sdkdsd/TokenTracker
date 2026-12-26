import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { copyRegistryPlugin } from "./scripts/copy-registry-plugin.mjs";

export default defineConfig({
  plugins: [copyRegistryPlugin(), react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/src/content/i18n/")) return "translations";
          if (id.includes("/node_modules/date-fns/")) return "calendar";
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api/": "http://127.0.0.1:7680",
      "/functions/": "http://127.0.0.1:7680",
    },
  },
});
