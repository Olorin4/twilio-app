import { defineConfig } from "vite";

export default defineConfig({
  root: "frontend",
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    proxy: Object.fromEntries(
      [
        "/token",
        "/leads",
        "/call-assist",
        "/ai-calls",
        "/call-logs",
        "/activity-counts",
        "/activity-views",
        "/reconcile",
        "/settings",
        "/message-logs",
        "/message-events",
        "/conversations",
        "/conversation",
        "/contacts",
        "/messages",
      ].map((route) => [
        route,
        // /ai-calls also carries the listen-in socket.
        { target: "http://localhost:3001", ws: route === "/ai-calls" },
      ]),
    ),
  },
});
