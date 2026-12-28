import {
	ContentFetchError,
	type FetchAttempt,
	type Schema,
} from "@truth-post/content";
import { useEffect, useState } from "react";
import { useShell } from "./ShellContext.tsx";

export type ContentState<T> =
	| { state: "loading" }
	| { state: "unavailable"; attempts: readonly FetchAttempt[]; reason: string }
	| {
			state: "ok";
			value: T;
			gatewayId: string;
			attempts: readonly FetchAttempt[];
	  };

const LOADING = { state: "loading" } as const;

type Fetched<T> = { cid: string; schema: Schema<T>; result: ContentState<T> };

function answers<T>(
	fetched: Fetched<T> | null,
	cid: string | null,
	schema: Schema<T>,
): fetched is Fetched<T> {
	return fetched?.cid === cid && fetched.schema === schema;
}

/**
 * Fetches a content-addressed document from the configured gateways in order, once `cid` is
 * known (`null` reads as loading). A document is only returned after `packages/content` verified
 * its bytes against the CID and the schema; otherwise the state is `unavailable` with every
 * gateway attempt. Either answer is returned only for the `cid` and `schema` it was fetched for;
 * `refresh()` fetches again while the last answer stays visible, and a verified document is never
 * replaced by a later failure.
 */
export function useContent<T>(
	cid: string | null,
	schema: Schema<T>,
): ContentState<T> {
	const { content, refreshed } = useShell();
	const [fetched, setFetched] = useState<Fetched<T> | null>(null);

	useEffect(() => {
		if (cid === null) return;
		let cancelled = false;
		const settle = (result: ContentState<T>) =>
			!cancelled &&
			setFetched((previous) =>
				answers(previous, cid, schema) &&
				previous.result.state === "ok" &&
				result.state !== "ok"
					? previous
					: { cid, schema, result },
			);
		refreshed(() => content.fetchJson(cid, schema)).then(
			({ value, gatewayId, attempts }) =>
				settle({ state: "ok", value, gatewayId, attempts }),
			(error: unknown) =>
				settle({
					state: "unavailable",
					attempts: error instanceof ContentFetchError ? error.attempts : [],
					reason: error instanceof Error ? error.message : String(error),
				}),
		);
		return () => {
			cancelled = true;
		};
	}, [cid, content, schema, refreshed]);

	return answers(fetched, cid, schema) ? fetched.result : LOADING;
}
