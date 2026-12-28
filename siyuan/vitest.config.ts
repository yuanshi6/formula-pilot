import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [{
    name: "siyuan-host",
    enforce: "pre",
    resolveId: id => id === "siyuan" ? "\0siyuan" : null,
    load: id => id === "\0siyuan" ? "export {}" : null,
  }],
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts"],
    clearMocks: true,
  },
});
