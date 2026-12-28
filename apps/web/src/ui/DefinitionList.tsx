import type { ReactNode } from "react";
import { classes } from "./classes.ts";

export type Definition = { term: string; detail: ReactNode };

/** Renders term and detail pairs; each term appears at most once in a list and keys its row. */
export function DefinitionList({
	items,
	compact = false,
}: {
	items: readonly Definition[];
	compact?: boolean;
}) {
	return (
		<dl className={classes("definitions", compact && "definitions--compact")}>
			{items.map(({ term, detail }) => (
				<div className="definitions__row" key={term}>
					<dt>{term}</dt>
					<dd>{detail}</dd>
				</div>
			))}
		</dl>
	);
}
