// Unit tests (npm test): pure logic of the server and the browser app, without a browser or network.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], environment: "node",
    // (Nothing listens there: what this computer's own model servers have loaded is no business of the tests.)
    env: { OLLAMA_URL: "http://127.0.0.1:9", STRATA_URL: "http://127.0.0.1:10" } },
});
