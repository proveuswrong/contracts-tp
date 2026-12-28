import type { Provenance, ReadRequirement, ReadSource } from "@truth-post/sdk";
import { useEffect, useRef, useState } from "react";
import { useShell } from "./ShellContext.tsx";

export type ReadAnswer<T> = {
	state: "ok";
	data: T;
	provenance: Provenance;
	refreshing: boolean;
};

export type ReadState<T> =
	{ state: "loading" } | { state: "error"; error: unknown } | ReadAnswer<T>;

/** For reads only an indexer can answer, such as ranked feeds and pool health. */
export const INDEXER_ONLY: ReadRequirement = { indexerOnly: true };

/** The values a read depends on; the read is repeated whenever one of them changes. */
export type ReadKey = readonly (string | bigint | null)[];

const LOADING = { state: "loading" } as const;

type Answer<T> = { id: string; result: ReadState<T> };

function encoded(value: unknown): [string, string] {
	return [typeof value, String(value)];
}

function readId(
	key: ReadKey,
	requirement: ReadRequirement | undefined,
): string {
	const terms = Object.entries(requirement ?? {})
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([name, value]) => [name, encoded(value)]);
	return JSON.stringify([terms, key.map(encoded)]);
}

/**
 * Reads through the shell's failover read source and re-reads on `refresh()`. While a refresh
 * re-reads it keeps the last data with `refreshing: true`, so mounted panels keep their local
 * state; when `key` or `requirement` change it reads as loading until the new answer arrives.
 */
export function useRead<T>(
	operation: (source: ReadSource) => Promise<T>,
	key: ReadKey,
	requirement?: ReadRequirement,
): ReadState<T> {
	const { read } = useShell();
	const id = readId(key, requirement);
	const latest = useRef({ operation, requirement });
	const [answer, setAnswer] = useState<Answer<T> | null>(null);

	useEffect(() => {
		latest.current = { operation, requirement };
	});

	useEffect(() => {
		let cancelled = false;
		const settle = (result: ReadState<T>) =>
			!cancelled && setAnswer({ id, result });
		setAnswer((previous) =>
			previous?.id === id && previous.result.state === "ok"
				? { id, result: { ...previous.result, refreshing: true } }
				: null,
		);
		read(latest.current.operation, latest.current.requirement).then(
			({ data, provenance }) =>
				settle({ state: "ok", data, provenance, refreshing: false }),
			(error: unknown) => settle({ state: "error", error }),
		);
		return () => {
			cancelled = true;
		};
	}, [read, id]);

	return answer?.id === id ? answer.result : LOADING;
}
