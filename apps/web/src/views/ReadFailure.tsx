import { ReadUnavailableError } from "@truth-post/sdk";
import { Notice } from "../ui/index.ts";

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The specific reason a page's record could not be read, with every source that was tried. */
export function ReadFailure({ error, what }: { error: unknown; what: string }) {
	if (!(error instanceof ReadUnavailableError)) {
		return (
			<Notice tone="negative" title={`${what} could not be read`} live>
				<p>{reasonOf(error)}</p>
			</Notice>
		);
	}
	return <SourcesFailure error={error} what={what} />;
}

function SourcesFailure({
	error,
	what,
}: {
	error: ReadUnavailableError;
	what: string;
}) {
	const title = error.indexerOnly
		? `${what} is unavailable: no indexer is answering`
		: `${what} could not be read from any source`;
	return (
		<Notice tone="negative" title={title} live>
			{error.indexerOnly ? (
				<p>
					Ranked feeds and pool health are computed by indexers and cannot be
					assembled from the chain alone.
				</p>
			) : null}
			<ul>
				{error.failures.map((failure) => (
					<li key={failure.id}>
						{failure.label}: {failure.reason}
					</li>
				))}
			</ul>
		</Notice>
	);
}

export function NotFound({ what }: { what: string }) {
	return (
		<Notice tone="neutral" title={`${what} not found`}>
			<p>No record with this identifier exists in this deployment.</p>
		</Notice>
	);
}

export function Loading({ what }: { what: string }) {
	return (
		<p className="meta" role="status">
			Loading {what}…
		</p>
	);
}
