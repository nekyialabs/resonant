import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev:web` serves the page with hot reload and forwards API and WebSocket
// traffic to the server started by `npm run dev`.
const target = `http://127.0.0.1:${process.env.PORT || 3199}`;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        // React changes rarely, so it gets its own file that a phone keeps between updates.
        // Markdown and code colouring are split off by the lazy imports in Markdown.tsx.
        codeSplitting: {
          // Not react-dom/server, which only the conversation export loads.
          groups: [{ name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/](?!server|cjs[\\/]react-dom-server)/ }],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": target,
      "/ws": { target, ws: true },
    },
  },
});
