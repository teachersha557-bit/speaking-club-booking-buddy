import { defineConfig } from "vitest/config";
import path from "node:path";

// End-to-end check of the booking engine against a REAL Postgres + PostgREST
// (BCL, Google and Gmail are faked). See scripts/e2e/README.md.
export default defineConfig({
  test: { environment: "node", globals: true, include: ["scripts/e2e/**/*.e2e.ts"], testTimeout: 60_000, fileParallelism: false },
  resolve: { alias: { "@": path.resolve(__dirname, "../../src") } },
});
