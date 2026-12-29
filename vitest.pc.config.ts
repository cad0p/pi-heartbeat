import { defineConfig } from "vitest/config";

/** Pi Roam's plugin (pc/), apart from the extension's own tests: @earendil-works/pi-roam needs a newer Node. */
export default defineConfig({
	test: {
		environment: "node",
		include: ["__tests__/pc/**/*.test.ts"],
	},
});
