import { defineConfig } from "vitest/config";

// Standalone config: this backend must never inherit the Lovable dev-tooling setup.
export default defineConfig({
  root: import.meta.dirname,
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
