import { defineConfig, devices } from "@playwright/test";
import { resolveStackUrls } from "@truth-post/stack/config";
import { resolveE2ePorts } from "./global-setup.ts";

const E2E_TEST_TIMEOUT_MS = 60_000;
const E2E_ASSERT_TIMEOUT_MS = 15_000;
const SINGLE_WORKER = 1;

export default defineConfig({
	testDir: ".",
	testMatch: "**/*.spec.ts",
	workers: SINGLE_WORKER,
	fullyParallel: false,
	timeout: E2E_TEST_TIMEOUT_MS,
	expect: {
		timeout: E2E_ASSERT_TIMEOUT_MS,
	},
	reporter: [["list"]],
	globalSetup: "./global-setup.ts",
	use: {
		baseURL: resolveStackUrls(resolveE2ePorts()).web,
		trace: "on-first-retry",
	},
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"] },
		},
	],
});
