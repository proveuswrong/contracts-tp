import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration } from "./time.ts";

test("durations are exact whole units, largest first, with zero spelled out", () => {
	assert.equal(formatDuration(0n), "0 seconds");
	assert.equal(formatDuration(1n), "1 second");
	assert.equal(formatDuration(3_600n), "1 hour");
	assert.equal(formatDuration(90_061n), "1 day 1 hour 1 minute 1 second");
	assert.equal(formatDuration(2n * 86_400n + 120n), "2 days 2 minutes");
});
