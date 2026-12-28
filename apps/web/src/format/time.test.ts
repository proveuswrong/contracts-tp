import assert from "node:assert/strict";
import { test } from "node:test";
import { chainTime, formatDuration } from "./time.ts";

test("durations are exact whole units, largest first, with zero spelled out", () => {
	assert.equal(formatDuration(0n), "0 seconds");
	assert.equal(formatDuration(1n), "1 second");
	assert.equal(formatDuration(3_600n), "1 hour");
	assert.equal(formatDuration(90_061n), "1 day 1 hour 1 minute 1 second");
	assert.equal(formatDuration(2n * 86_400n + 120n), "2 days 2 minutes");
});

test("an unset chain time is not a date: zero and null read as not recorded", () => {
	assert.equal(chainTime(0n), null);
	assert.equal(chainTime(null), null);
	assert.equal(chainTime(1n)?.iso, "1970-01-01T00:00:01.000Z");
});
