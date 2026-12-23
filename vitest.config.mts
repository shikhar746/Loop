import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("./", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${root}` },
      // `server-only` throws outside a React Server Component bundle; tests import server modules directly.
      { find: /^server-only$/, replacement: `${root}tests/stubs/server-only.ts` },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Dummy values so lib/env.ts loads without a .env file, and tests never see real keys.
    env: {
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
      DIRECT_URL: "postgresql://test:test@localhost:5432/test",
      NEXTAUTH_SECRET: "test-only-secret-at-least-32-characters",
      AI_PROVIDER: "gemini",
      GEMINI_API_KEY: "test-gemini-key",
      ANTHROPIC_API_KEY: "sk-ant-test-key",
      VOYAGE_API_KEY: "test-voyage-key",
    },
  },
});
