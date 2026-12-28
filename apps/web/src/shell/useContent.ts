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

/**
 * Fetches a content-addressed document from the configured gateways in order, once `cid` is
 * known (`null` reads as loading). A document is only returned after `packages/content` verified
 * its bytes against the CID and the schema; otherwise the state is `unavailable` with every
 * gateway attempt. Either answer is returned only for the `cid` and `schema` it was fetched for.
 */
export function useContent<T>(
	cid: string | null,
	schema: Schema<T>,
): ContentState<T> {
	const { content } = useShell();
	const [fetched, setFetched] = useState<Fetched<T> | null>(null);

	useEffect(() => {
		if (cid === null) return;
		let cancelled = false;
		const settle = (result: ContentState<T>) =>
			!cancelled && setFetched({ cid, schema, result });
		content.fetchJson(cid, schema).then(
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
	}, [cid, content, schema]);

	return fetched?.cid === cid && fetched.schema === schema
		? fetched.result
		: LOADING;
}
