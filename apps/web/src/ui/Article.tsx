import type { ReactNode } from "react";
import {
	type ArticleBodyFormat,
	type Block,
	type Inline,
	parseArticle,
} from "../format/markdown.ts";

function renderInline(nodes: readonly Inline[]): ReactNode[] {
	return nodes.map((node, index): ReactNode => {
		const key = `${node.kind}-${index}`;
		if (node.kind === "text") return node.text;
		if (node.kind === "code") return <code key={key}>{node.text}</code>;
		if (node.kind === "strong")
			return <strong key={key}>{renderInline(node.children)}</strong>;
		if (node.kind === "emphasis")
			return <em key={key}>{renderInline(node.children)}</em>;
		return (
			<a key={key} href={node.href} rel="noopener noreferrer nofollow">
				{renderInline(node.children)}
			</a>
		);
	});
}

function renderBlock(block: Block): ReactNode {
	const key = block.key;
	switch (block.kind) {
		case "heading": {
			const Heading = `h${block.level}` as const;
			return <Heading key={key}>{renderInline(block.children)}</Heading>;
		}
		case "paragraph":
			return <p key={key}>{renderInline(block.children)}</p>;
		case "quote":
			return (
				<blockquote key={key}>
					<p>{renderInline(block.children)}</p>
				</blockquote>
			);
		case "list": {
			const List = block.ordered ? "ol" : "ul";
			return (
				<List key={key}>
					{block.items.map((item) => (
						<li key={item.key}>{renderInline(item.children)}</li>
					))}
				</List>
			);
		}
	}
}

export function Article({
	body,
	format,
}: {
	body: string;
	format: ArticleBodyFormat;
}) {
	return (
		<div className="article-body">
			{parseArticle(body, format).map(renderBlock)}
		</div>
	);
}
