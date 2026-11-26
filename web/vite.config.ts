import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev:web` serves the page with hot reload and forwards API and WebSocket
// traffic to the server started by `npm run dev`.
const target = `http://127.0.0.1:${process.env.PORT || 3199}`;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    proxy: {
      "/api": target,
      "/ws": { target, ws: true },
    },
  },
});
