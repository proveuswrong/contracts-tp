import type { Locator, Page } from "@playwright/test";
import type { SeedManifest } from "@truth-post/stack/seed";
import { expect, test } from "./fixtures.ts";

const NEWS_POOL = "truth-post-news";
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const NO_ASSESSMENT = "No relevance assessment yet";
const UNIX_EPOCH_YEAR = "1970";

type Story = keyof SeedManifest["claimIds"];

const poolPath = (seed: SeedManifest) => `/pools/${seed.poolIds[NEWS_POOL]}`;
const claimPath = (seed: SeedManifest, story: Story) =>
	`${poolPath(seed)}/claims/${seed.claimIds[story]}`;

const feed = (page: Page, name: string) => page.getByRole("list", { name });

const entry = (list: Locator, seed: SeedManifest, story: Story) =>
	list.getByRole("listitem").filter({
		has: list.page().locator(`a[href="${claimPath(seed, story)}"]`),
	});

async function linkedClaims(list: Locator): Promise<string[]> {
	return list
		.getByRole("heading")
		.getByRole("link")
		.evaluateAll((links) =>
			links.map((link) => link.getAttribute("href") ?? ""),
		);
}

const claimBadge = (page: Page) =>
	page.getByRole("main").getByRole("article").first().locator("header .badge");

test("the main feed ranks by adopted relevance and prints an exact zero as a score", async ({
	page,
	seed,
}) => {
	await page.goto(`${poolPath(seed)}?order=relevance_only`);
	const main = feed(page, "Main Feed");
	await expect(main).toBeVisible();
	await expect(
		page.getByRole("radio", { name: "Relevance only" }),
	).toBeChecked();
	const ranked: Story[] = [
		"frontPage",
		"challengeFailed",
		"adoptedScore",
		"routine",
		"zeroScore",
	];
	const order = await linkedClaims(main);
	expect(
		order.filter((href) =>
			ranked.some((story) => claimPath(seed, story) === href),
		),
	).toEqual(ranked.map((story) => claimPath(seed, story)));
	const zero = entry(main, seed, "zeroScore");
	await expect(zero).toContainText("Relevance 0.00");
	await expect(zero).not.toContainText(NO_ASSESSMENT);
	await expect(main).not.toContainText(NO_ASSESSMENT);
});

test("a claim awaiting relevance is absent from the ranked feed but reachable directly", async ({
	page,
	seed,
}) => {
	await page.goto(poolPath(seed));
	await expect(feed(page, "Main Feed")).toBeVisible();
	await expect(
		entry(feed(page, "Main Feed"), seed, "noAssessment"),
	).toHaveCount(0);
	await page.getByRole("link", { name: "Awaiting relevance" }).click();
	const pending = feed(page, "Awaiting relevance");
	const waiting = entry(pending, seed, "noAssessment");
	await expect(waiting).toHaveCount(1);
	await expect(waiting).not.toContainText(/Relevance \d/);
	await expect(page.getByRole("group", { name: "Order" })).toHaveCount(0);
	await page.goto(claimPath(seed, "noAssessment"));
	await expect(page.getByRole("main")).toContainText(NO_ASSESSMENT);
	await expect(page.getByRole("main")).not.toContainText("Relevance 0.00");
});

test("under dispute lists the disputed claim without ranking it", async ({
	page,
	seed,
}) => {
	await page.goto(`${poolPath(seed)}/under-dispute`);
	const disputed = feed(page, "Under Dispute");
	await expect(entry(disputed, seed, "underDispute")).toContainText(
		"Under dispute",
	);
	await expect(page.getByRole("group", { name: "Order" })).toHaveCount(0);
	await expect(entry(feed(page, "Under Dispute"), seed, "routine")).toHaveCount(
		0,
	);
});

test("the archive keeps debunked, forfeited and withdrawn claims as records, unranked", async ({
	page,
	seed,
}) => {
	await page.goto(`${poolPath(seed)}/archive`);
	const archive = feed(page, "Archive");
	for (const story of [
		"debunked",
		"nonFalsifiable",
		"timeout",
		"withdrawn",
	] as const) {
		await expect(entry(archive, seed, story)).toHaveCount(1);
	}
	await expect(entry(archive, seed, "frontPage")).toHaveCount(0);
	await expect(page.getByRole("group", { name: "Order" })).toHaveCount(0);
});

test("a historical record without an assessment says none will come and prints no unset time as a date", async ({
	page,
	seed,
}) => {
	await page.goto(claimPath(seed, "debunked"));
	const main = page.getByRole("main");
	await expect(main.getByRole("region", { name: "Challenges" })).toBeVisible();
	await expect(main).not.toContainText(UNIX_EPOCH_YEAR);
	const scores = main.getByRole("region", { name: "Scores" });
	await expect(scores).toContainText("none will be");
	await expect(scores).not.toContainText(NO_ASSESSMENT);
});

test("a new revision does not inherit the previous revision's score", async ({
	page,
	seed,
}) => {
	await page.goto(poolPath(seed));
	await expect(entry(feed(page, "Main Feed"), seed, "amended")).toHaveCount(0);
	await page.goto(claimPath(seed, "amended"));
	const main = page.getByRole("main");
	await expect(main).toContainText("Revision 2");
	const relevance = main.getByRole("region", { name: "Scores" });
	await expect(relevance).toContainText(NO_ASSESSMENT);
	await expect(relevance).toContainText("never carried over");
});

test("each adjudication record reads as its own status", async ({
	page,
	seed,
}) => {
	const expected: [story: Story, label: string, explanation: RegExp][] = [
		[
			"routine",
			"Unchallenged",
			/No challenge to this revision has been resolved/,
		],
		[
			"challengeFailed",
			"Challenge failed",
			/does not validate every proposition/,
		],
		[
			"debunked",
			"Debunked on the merits",
			/The external court upheld a challenge/,
		],
		["timeout", "Debunked by forfeiture", /not a finding on the merits/],
		["withdrawn", "Withdrawn", /historical record/],
	];
	for (const [story, label, explanation] of expected) {
		await page.goto(claimPath(seed, story));
		await expect(claimBadge(page)).toHaveText(new RegExp(`${label}$`));
		await expect(page.getByRole("main")).toContainText(explanation);
	}
	await page.goto(claimPath(seed, "noAssessment"));
	await expect(claimBadge(page)).toHaveText(/Unchallenged$/);
	await expect(page.getByRole("main")).toContainText(NO_ASSESSMENT);
});

test("reading by keyboard keeps landmarks and fits phone and desktop screens", async ({
	page,
	seed,
}) => {
	for (const viewport of [PHONE, DESKTOP]) {
		await page.setViewportSize(viewport);
		await page.goto(poolPath(seed));
		await expect(page.getByRole("banner")).toBeVisible();
		await expect(
			page.getByRole("navigation", { name: "Primary" }),
		).toBeVisible();
		await expect(
			page.getByRole("navigation", { name: "Feed views" }),
		).toBeVisible();
		await expect(page.getByRole("contentinfo")).toBeVisible();
		await expect(
			page.getByRole("region", { name: "Simulated adjudication" }),
		).toBeVisible();
		await page.keyboard.press("Tab");
		await expect(
			page.getByRole("link", { name: "Skip to content" }),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("main")).toBeFocused();
		await page.getByRole("radio", { name: "Relevance only" }).focus();
		await page.keyboard.press("Space");
		await expect(page).toHaveURL(/order=relevance_only/);
		const first = feed(page, "Main Feed")
			.getByRole("heading")
			.getByRole("link")
			.first();
		await first.focus();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(/\/claims\/\d+$/);
		await expect(page.getByRole("main")).toBeFocused();
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - window.innerWidth,
		);
		expect(
			overflow,
			`horizontal overflow at ${viewport.width} px`,
		).toBeLessThanOrEqual(0);
	}
});
