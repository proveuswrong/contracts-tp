import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { etherUnits } from "viem";
import { contractsVariable } from "../scripts/contracts.ts";
import {
	buildNewsProfilesJson,
	fixturesVariable,
	NEWS_PROFILES_SNAPSHOT_URL,
	resolveFixturesDir,
} from "../scripts/sync-news-profiles.ts";
import {
	assertProposalHundredths,
	assertReportThousandths,
	BPS,
	compareFractions,
	DEVELOPMENT_NEWS_POOL_DEFAULTS,
	deriveRoundRewardFloorWei,
	formatFraction,
	formatFractionParts,
	formatUnits,
	fraction,
	fractionToNumber,
	gcd,
	multiplyFractions,
	NEWS_POOL_PROFILE_SOURCES,
	NEWS_POOL_PROFILES,
	PROPOSAL_GRID,
	quoteChallengePricing,
	REFERENCE_NEWS_POOL_DEFAULTS,
	REPORT_GRID,
	WAD,
} from "../src/index.ts";

describe("exact fraction arithmetic", () => {
	it("rejects non-positive denominators", () => {
		assert.equal(gcd(0n, 0n), 0n);
		assert.throws(() => fraction(1n, 0n), RangeError);
		assert.throws(() => fraction(1n, -5n), RangeError);
		assert.throws(
			() =>
				compareFractions(
					{ numerator: 1n, denominator: -2n },
					{ numerator: 0n, denominator: 1n },
				),
			RangeError,
		);
		assert.throws(
			() =>
				multiplyFractions(
					{ numerator: 1n, denominator: -2n },
					{ numerator: 1n, denominator: -3n },
				),
			RangeError,
		);
	});

	it("orders exact fractions without floating-point loss", () => {
		const left = fraction(
			1_000_000_000_000_000_001n,
			1_000_000_000_000_000_002n,
		);
		const right = fraction(
			1_000_000_000_000_000_002n,
			1_000_000_000_000_000_003n,
		);
		assert.equal(compareFractions(left, right), -1);
		assert.equal(compareFractions(right, left), 1);
		assert.equal(compareFractions(fraction(2n, 4n), fraction(1n, 2n)), 0);
	});

	it("multiplies and reduces exact fractions", () => {
		assert.deepEqual(multiplyFractions(fraction(6n, 10n), fraction(5n, 8n)), {
			numerator: 3n,
			denominator: 8n,
		});
		assert.deepEqual(multiplyFractions(fraction(0n, 10n), fraction(5n, 8n)), {
			numerator: 0n,
			denominator: 1n,
		});
	});

	it("truncates non-terminating scores with ellipsis and renders wei exactly", () => {
		assert.deepEqual(formatFraction({ numerator: 0n, denominator: 15_000n }), {
			text: "0.00",
			exact: true,
		});
		assert.deepEqual(
			formatFraction({ numerator: 2_000n, denominator: 3_000n }, 2, 4),
			{ text: "0.6666…", exact: false },
		);
		assert.deepEqual(
			formatFraction({ numerator: 995n, denominator: 1_000n }, 2, 2),
			{ text: "0.99…", exact: false },
		);
		assert.deepEqual(
			formatFraction({ numerator: 3_000n, denominator: 3_000n }, 2, 4),
			{ text: "1.00", exact: true },
		);
		assert.equal(
			formatFractionParts({ numerator: 820n, denominator: 1_000n }),
			"820 / 1,000",
		);
		assert.equal(formatUnits(1n, etherUnits.wei), "0.000000000000000001");
		assert.equal(
			formatUnits(12_500_000_000_000_000n, etherUnits.wei),
			"0.0125",
		);
		assert.equal(
			formatUnits(1_234_000_000_000_000_000_000n, etherUnits.wei),
			"1,234",
		);
		assert.equal(formatUnits(-5n, 1), "-0.5");
		assert.throws(
			() => formatFraction({ numerator: 1n, denominator: 2n }, 4, 2),
			RangeError,
		);
		assert.throws(
			() => formatFraction({ numerator: 1n, denominator: 2n }, -1, 2),
			RangeError,
		);
		assert.throws(() => formatUnits(1n, -1), RangeError);
		assert.throws(() => formatUnits(1n, 1.5), RangeError);
		assert.equal(
			fractionToNumber({ numerator: 1n, denominator: 10_000_000n }),
			1e-7,
		);
		assert.equal(
			fractionToNumber({ numerator: 10n ** 303n, denominator: 1n }),
			1e303,
		);
		assert.throws(
			() => fractionToNumber({ numerator: 1n, denominator: -2n }),
			RangeError,
		);
	});
});

describe("protocol math and grid validation", () => {
	it("derives roundRewardFloorWei from target size and per-seat fee", () => {
		const seatFee = 5_000_000_000_000_000n;
		assert.equal(
			deriveRoundRewardFloorWei(15, seatFee),
			75_000_000_000_000_000n,
		);
		assert.throws(() => deriveRoundRewardFloorWei(0, seatFee), RangeError);
		assert.throws(() => deriveRoundRewardFloorWei(15, 0n), RangeError);
	});

	it("quotes challenge pricing across the minChallengeStakeWei boundary", () => {
		const params = {
			minChallengeStakeWei: 12_500_000_000_000_000n,
			challengeTaxBps: 50,
		};
		const arbFee = 10_000_000_000_000_000n;

		const smallBondQuote = quoteChallengePricing(
			20_000_000_000_000_000n,
			params,
			arbFee,
		);
		assert.equal(smallBondQuote.counterStakeWei, 12_500_000_000_000_000n);
		assert.equal(smallBondQuote.challengeTaxWei, 100_000_000_000_000n);
		assert.equal(
			smallBondQuote.totalValueWei,
			12_500_000_000_000_000n + 100_000_000_000_000n + arbFee,
		);

		const largeBondQuote = quoteChallengePricing(
			100_000_000_000_000_000n,
			params,
			arbFee,
		);
		assert.equal(largeBondQuote.counterStakeWei, 25_000_000_000_000_000n);
		assert.equal(largeBondQuote.challengeTaxWei, 500_000_000_000_000n);
		assert.equal(
			largeBondQuote.totalValueWei,
			25_000_000_000_000_000n + 500_000_000_000_000n + arbFee,
		);
		assert.throws(() => quoteChallengePricing(-1n, params, arbFee), RangeError);
		assert.throws(() => quoteChallengePricing(1n, params, -1n), RangeError);
	});

	it("enforces exact report thousandths and proposal hundredths grids", () => {
		assert.equal(REPORT_GRID, 1_000);
		assert.equal(PROPOSAL_GRID, 100);
		assert.equal(BPS, 10_000n);
		assert.equal(WAD, 10n ** 18n);

		assert.doesNotThrow(() => assertReportThousandths(0));
		assert.doesNotThrow(() => assertReportThousandths(1_000));
		assert.throws(() => assertReportThousandths(-1), RangeError);
		assert.throws(() => assertReportThousandths(1_001), RangeError);
		assert.throws(() => assertReportThousandths(0.5), RangeError);

		assert.doesNotThrow(() => assertProposalHundredths(0));
		assert.doesNotThrow(() => assertProposalHundredths(100));
		assert.throws(() => assertProposalHundredths(-1), RangeError);
		assert.throws(() => assertProposalHundredths(101), RangeError);
	});

	it("loads reference and development news pool profiles from shared fixtures", () => {
		assert.equal(REFERENCE_NEWS_POOL_DEFAULTS.illustrativeOnly, true);
		assert.equal(DEVELOPMENT_NEWS_POOL_DEFAULTS.illustrativeOnly, true);
		assert.equal(
			REFERENCE_NEWS_POOL_DEFAULTS.authorChallengeFailedRepReward,
			1n,
		);
		assert.equal(
			DEVELOPMENT_NEWS_POOL_DEFAULTS.authorChallengeFailedRepReward,
			1n,
		);
		assert.equal(REFERENCE_NEWS_POOL_DEFAULTS.seatSize, WAD);
		assert.equal(DEVELOPMENT_NEWS_POOL_DEFAULTS.seatSize, WAD);
		assert.equal(REFERENCE_NEWS_POOL_DEFAULTS.commitWindowSeconds, 3_600n);
		assert.equal(REFERENCE_NEWS_POOL_DEFAULTS.revealWindowSeconds, 3_600n);
		assert.ok(
			DEVELOPMENT_NEWS_POOL_DEFAULTS.withdrawalCooldownSeconds <
				REFERENCE_NEWS_POOL_DEFAULTS.withdrawalCooldownSeconds,
		);
		assert.equal(NEWS_POOL_PROFILES.reference, REFERENCE_NEWS_POOL_DEFAULTS);
		assert.equal(
			NEWS_POOL_PROFILES.development,
			DEVELOPMENT_NEWS_POOL_DEFAULTS,
		);
		assert.ok(NEWS_POOL_PROFILE_SOURCES.developmentSource.length > 0);
		assert.ok(
			NEWS_POOL_PROFILE_SOURCES.parameters.authorChallengeFailedRepReward
				.length > 0,
		);
		const workDir = mkdtempSync(join(tmpdir(), "truth-post-profiles-"));
		try {
			writeFileSync(
				join(workDir, "news-profiles.json"),
				JSON.stringify({
					illustrativeOnly: true,
					developmentSource: "test-source",
					parameters: {
						commitWindowSeconds: { policy: true, source: "policy" },
						authorChallengeFailedRepRewardUnits: {
							reference: "1",
							source: "ref",
						},
					},
				}),
			);
			writeFileSync(
				join(workDir, "policy-refs.json"),
				JSON.stringify({ relevancePolicy: { commitWindowSeconds: 180 } }),
			);
			const built = JSON.parse(
				buildNewsProfilesJson(pathToFileURL(workDir)),
			) as {
				profiles: Record<string, Record<string, string>>;
			};
			assert.equal(built.profiles.reference?.commitWindowSeconds, "180");
			assert.equal(
				built.profiles.development?.authorChallengeFailedRepReward,
				"1",
			);

			for (const badValue of [undefined, "abc", 1e21]) {
				writeFileSync(
					join(workDir, "policy-refs.json"),
					JSON.stringify({
						relevancePolicy:
							badValue === undefined ? {} : { commitWindowSeconds: badValue },
					}),
				);
				assert.throws(
					() => buildNewsProfilesJson(pathToFileURL(workDir)),
					/Missing numeric policy-refs\.json relevancePolicy\.commitWindowSeconds/,
				);
			}
		} finally {
			rmSync(workDir, { recursive: true, force: true });
		}
	});

	it("resolves fixtures beside TRUTH_POST_CONTRACTS_DIR and rejects invalid explicit overrides", () => {
		const savedContracts = process.env[contractsVariable];
		const savedFixtures = process.env[fixturesVariable];
		const workDir = mkdtempSync(join(tmpdir(), "truth-post-contracts-dir-"));
		try {
			delete process.env[fixturesVariable];
			const fakeContracts = join(workDir, "contracts");
			const fakeFixtures = join(workDir, "fixtures");
			mkdirSync(fakeContracts);
			mkdirSync(fakeFixtures);
			process.env[contractsVariable] = fakeContracts;
			assert.equal(
				resolveFixturesDir([])?.href,
				pathToFileURL(fakeFixtures + sep).href,
			);

			rmSync(fakeFixtures, { recursive: true, force: true });
			assert.throws(
				() => resolveFixturesDir([]),
				new RegExp(contractsVariable),
			);

			process.env[contractsVariable] = join(workDir, "missing");
			assert.throws(
				() => resolveFixturesDir([]),
				new RegExp(contractsVariable),
			);

			process.env[fixturesVariable] = join(workDir, "missing-fixtures");
			assert.throws(() => resolveFixturesDir([]), new RegExp(fixturesVariable));

			const regularFile = join(workDir, "not-a-directory");
			writeFileSync(regularFile, "");
			process.env[fixturesVariable] = regularFile;
			assert.throws(() => resolveFixturesDir([]), new RegExp(fixturesVariable));
		} finally {
			if (savedContracts === undefined) {
				delete process.env[contractsVariable];
			} else {
				process.env[contractsVariable] = savedContracts;
			}
			if (savedFixtures === undefined) {
				delete process.env[fixturesVariable];
			} else {
				process.env[fixturesVariable] = savedFixtures;
			}
			rmSync(workDir, { recursive: true, force: true });
		}
	});
});

describe("shared news profiles fixture sync", () => {
	let fixturesDir: URL | undefined;
	let fixturesError: unknown;
	try {
		fixturesDir = resolveFixturesDir([]);
	} catch (error) {
		fixturesError = error;
	}
	const fixturesUnavailable = `no contracts fixtures checkout; set ${contractsVariable} to check news pool profiles`;
	const shouldRunSyncCheck =
		fixturesDir !== undefined || fixturesError !== undefined;
	const syncTestName = shouldRunSyncCheck
		? "keeps the committed news profiles snapshot in sync with shared fixtures when present"
		: fixturesUnavailable;
	it(syncTestName, {
		skip: shouldRunSyncCheck ? false : fixturesUnavailable,
	}, () => {
		if (fixturesError !== undefined) {
			throw fixturesError;
		}
		assert.ok(fixturesDir);
		const generated = readFileSync(NEWS_PROFILES_SNAPSHOT_URL, "utf8");
		assert.equal(generated, buildNewsProfilesJson(fixturesDir));
	});
});
