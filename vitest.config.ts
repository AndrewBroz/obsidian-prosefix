import { defineConfig } from "vitest/config";

// The e2e specs run under wdio and mocha, so vitest must not collect them.
export default defineConfig({
	test: { include: ["test/unit/**/*.test.ts"], setupFiles: ["test/unit/setup.ts"] },
});
