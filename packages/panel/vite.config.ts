import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// En desarrollo, /v1, /admin y /health van a loro-cloud en :3000.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/v1": "http://localhost:3000", "/admin": "http://localhost:3000", "/health": "http://localhost:3000" } },
  build: { outDir: "dist", sourcemap: false },
});
