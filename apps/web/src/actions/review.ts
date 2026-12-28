import { type Session, verifySession } from "../wallet/connect.ts";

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
