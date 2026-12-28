import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArticle } from "./markdown.ts";

test("links keep only http, https and mailto targets; anything else renders as plain emphasis", () => {
	const [block] = parseArticle(
		"See [court](https://example.org/r) and [x](javascript:alert(1)) now",
		"markdown",
	);
	assert.deepEqual(block, {
		key: 0,
		kind: "paragraph",
		children: [
			{ kind: "text", text: "See " },
			{
				kind: "link",
				href: "https://example.org/r",
				children: [{ kind: "text", text: "court" }],
			},
			{ kind: "text", text: " and " },
			{ kind: "emphasis", children: [{ kind: "text", text: "x" }] },
			{ kind: "text", text: " now" },
		],
	});
});

test("a heading directly followed by text splits into a heading below the page title and a paragraph", () => {
	const blocks = parseArticle(
		"# Findings\nThe ministry *confirmed* it.\n\n- one\n- two",
		"markdown",
	);
	assert.deepEqual(
		blocks.map((block) => [
			block.kind,
			block.kind === "heading" ? block.level : null,
		]),
		[
			["heading", 2],
			["paragraph", null],
			["list", null],
		],
	);
	assert.deepEqual(parseArticle("# Findings\nplain *text*", "plain")[0], {
		key: 0,
		kind: "paragraph",
		children: [{ kind: "text", text: "# Findings plain *text*" }],
	});
});

test("link destinations keep balanced parentheses, consecutive headings stay headings, and long bodies parse", () => {
	const [link] = parseArticle(
		"[ref](https://example.org/a(b)) end",
		"markdown",
	);
	assert.deepEqual(link?.kind === "paragraph" && link.children, [
		{
			kind: "link",
			href: "https://example.org/a(b)",
			children: [{ kind: "text", text: "ref" }],
		},
		{ kind: "text", text: " end" },
	]);
	assert.deepEqual(
		parseArticle("# First\n# Second", "markdown").map((block) => block.kind),
		["heading", "heading"],
	);
	const tokens = 200_000;
	const [long] = parseArticle("*x* ".repeat(tokens), "markdown");
	assert.equal(
		long?.kind === "paragraph" && long.children.length,
		2 * tokens - 1,
	);
});

const OPENERS = 100_000;
const LINEAR_TIME_MS = 1_000;

test("a long run of unclosed link openers parses in linear time and stays text", () => {
	const hostile = `${"[".repeat(OPENERS)}a](x y)`;
	const started = performance.now();
	const [block] = parseArticle(hostile, "markdown");
	assert.ok(performance.now() - started < LINEAR_TIME_MS);
	assert.deepEqual(block?.kind === "paragraph" && block.children, [
		{ kind: "text", text: hostile },
	]);
});
