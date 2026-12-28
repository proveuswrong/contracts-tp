import type { ARTICLE_BODY_FORMATS } from "@truth-post/content";

export type ArticleBodyFormat = (typeof ARTICLE_BODY_FORMATS)[number];

/**
 * A deliberately small Markdown subset for article bodies: headings, paragraphs, bullet and
 * numbered lists, block quotes, and inline code, strong, emphasis and links. It produces a tree,
 * never HTML, so author text cannot inject markup; only http, https and mailto links survive.
 * Every block and list item carries `key`, the source line it starts on, as its identity.
 */
export type Inline =
	| { kind: "text"; text: string }
	| { kind: "code"; text: string }
	| { kind: "strong"; children: Inline[] }
	| { kind: "emphasis"; children: Inline[] }
	| { kind: "link"; href: string; children: Inline[] };

/** `#` maps to the first level, so a body heading always sits below the page title. */
const HEADING_LEVELS = [2, 3, 4] as const;
type HeadingLevel = (typeof HEADING_LEVELS)[number];

export type ListItem = { key: number; children: Inline[] };

export type Block = { key: number } & (
	| { kind: "heading"; level: HeadingLevel; children: Inline[] }
	| { kind: "paragraph"; children: Inline[] }
	| { kind: "quote"; children: Inline[] }
	| { kind: "list"; ordered: boolean; items: ListItem[] }
);

type Line = { number: number; text: string };

const SAFE_LINK = /^(https?:|mailto:)/i;
const INLINE =
	/`(?<code>[^`]+)`|\*\*(?<strong>[^*]+)\*\*|\*(?<starred>[^*]+)\*|_(?<underscored>[^_]+)_|\[(?<label>[^[\]]+)\]\((?<href>(?:[^()\s]|\([^()\s]*\))+)\)/g;
const HEADING = new RegExp(
	`^(?<hashes>#{1,${HEADING_LEVELS.length}})\\s+(?<content>.*)$`,
);
const BULLET = /^[-*]\s+(?<content>.*)$/;
const NUMBERED = /^\d+[.)]\s+(?<content>.*)$/;
const QUOTE = /^>\s?(?<content>.*)$/;

function inlineNode(groups: Record<string, string | undefined>): Inline {
	const { code, strong, label = "", href = "" } = groups;
	const emphasis = groups.starred ?? groups.underscored;
	if (code !== undefined) return { kind: "code", text: code };
	if (strong !== undefined)
		return { kind: "strong", children: parseInline(strong) };
	if (emphasis !== undefined)
		return { kind: "emphasis", children: parseInline(emphasis) };
	const children = parseInline(label);
	return SAFE_LINK.test(href)
		? { kind: "link", href, children }
		: { kind: "emphasis", children };
}

export function parseInline(source: string): Inline[] {
	const nodes: Inline[] = [];
	let consumed = 0;
	for (const match of source.matchAll(INLINE)) {
		if (match.index > consumed)
			nodes.push({ kind: "text", text: source.slice(consumed, match.index) });
		nodes.push(inlineNode(match.groups ?? {}));
		consumed = match.index + match[0].length;
	}
	if (consumed < source.length)
		nodes.push({ kind: "text", text: source.slice(consumed) });
	return nodes;
}

function joinedText(lines: readonly Line[], pattern?: RegExp): string {
	return lines
		.map((line) =>
			(pattern?.exec(line.text)?.groups?.content ?? line.text).trim(),
		)
		.join(" ");
}

function joined(lines: readonly Line[], pattern?: RegExp): Inline[] {
	return parseInline(joinedText(lines, pattern));
}

function parseBlock(lines: readonly Line[]): Block {
	const [first] = lines as [Line, ...Line[]];
	const key = first.number;
	const heading = HEADING.exec(first.text);
	if (heading) {
		const depth = heading.groups?.hashes?.length ?? 1;
		const level = HEADING_LEVELS[depth - 1] ?? HEADING_LEVELS[0];
		return {
			key,
			kind: "heading",
			level,
			children: parseInline(heading.groups?.content ?? ""),
		};
	}
	for (const [pattern, ordered] of [
		[BULLET, false],
		[NUMBERED, true],
	] as const) {
		if (lines.every((line) => pattern.test(line.text))) {
			const items = lines.map((line) => ({
				key: line.number,
				children: joined([line], pattern),
			}));
			return { key, kind: "list", ordered, items };
		}
	}
	if (lines.every((line) => QUOTE.test(line.text)))
		return { key, kind: "quote", children: joined(lines, QUOTE) };
	return { key, kind: "paragraph", children: joined(lines) };
}

function runs(source: string, headings: boolean): Line[][] {
	const result: Line[][] = [];
	let current: Line[] = [];
	const close = () => {
		if (current.length > 0) result.push(current);
		current = [];
	};
	for (const [number, raw] of source.split(/\r\n?|\n/).entries()) {
		const line = { number, text: raw.trim() };
		if (line.text === "") close();
		else if (headings && HEADING.test(line.text)) {
			close();
			result.push([line]);
		} else current.push(line);
	}
	close();
	return result;
}

export function parseArticle(
	source: string,
	format: ArticleBodyFormat,
): Block[] {
	if (format === "plain") {
		return runs(source, false).map((lines) => ({
			key: (lines[0] as Line).number,
			kind: "paragraph",
			children: [{ kind: "text", text: joinedText(lines) }],
		}));
	}
	return runs(source, true).map(parseBlock);
}
