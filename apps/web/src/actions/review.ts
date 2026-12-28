import type { Claim } from "@truth-post/sdk";
import { type Session, verifySession } from "../wallet/connect.ts";

type Header = Pick<Claim, "poolId" | "currentRevision" | "authorBondWei">;
type Pins = Pick<
	Claim,
	"claimManifestCid" | "articleBodyCid" | "revisionHistoryCid"
>;
export function assertClaimTarget(
	reviewed: Header & Pins,
	live: Header,
	pins: Pins,
) {
	if (
		reviewed.poolId !== live.poolId ||
		reviewed.currentRevision !== live.currentRevision ||
		reviewed.authorBondWei !== live.authorBondWei ||
		reviewed.claimManifestCid !== pins.claimManifestCid ||
		reviewed.articleBodyCid !== pins.articleBodyCid ||
		reviewed.revisionHistoryCid !== pins.revisionHistoryCid
	)
		throw new Error(
			"The displayed claim no longer matches the contract. Refresh before continuing.",
		);
}

export async function authorizeReview(
	reviewed: Session,
	current: () => Session | undefined,
	prepare: () => Promise<void>,
) {
	function assertCurrent() {
		if (current() !== reviewed)
			throw new Error(
				"Reconnect and review again. The original session has ended.",
			);
	}
	assertCurrent();
	await verifySession(reviewed);
	assertCurrent();
	await prepare();
	await verifySession(reviewed);
	assertCurrent();
}
