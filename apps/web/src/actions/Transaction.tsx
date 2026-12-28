import {
	type Claim,
	createContractReads,
	type DeploymentConfig,
	type PreparedCall,
	submitPreparedCall,
} from "@truth-post/sdk";
import {
	createContext,
	type FormEvent,
	type ReactNode,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type Address,
	BaseError,
	createPublicClient,
	http,
	type PublicClient,
	type Hash as TransactionHash,
	type TransactionReceipt,
} from "viem";
import { type Shell, useRouter, useShell } from "../shell/index.ts";
import {
	Button,
	DefinitionList,
	Dialog,
	EthAmount,
	Hash,
	Notice,
} from "../ui/index.ts";
import type { Session } from "../wallet/connect.ts";
import {
	syntheticLabel,
	useWallet,
	WalletProvider,
} from "../wallet/Wallet.tsx";
import { type DocumentBytes, publishDocuments } from "./documents.ts";
import { problem } from "./input.ts";
import { assertClaimTarget, authorizeReview } from "./review.ts";

type Reads = ReturnType<typeof createContractReads>;
type Plan = {
	call: PreparedCall;
	review: ReactNode;
	result: ReactNode | ((receipt: TransactionReceipt) => ReactNode);
	documents?: readonly DocumentBytes[];
	beforeSigning?: () => Promise<void>;
};
type Review = Plan & {
	session: Session;
	title: string;
	claim: Claim | undefined;
};
type Build = (input: {
	deployment: DeploymentConfig;
	account: Address;
	data: FormData;
	reads: Reads;
	now: bigint;
}) => Plan | Promise<Plan>;
type Actions = {
	reads: Reads | undefined;
	publicClient: PublicClient | undefined;
	now: bigint | undefined;
	open: (review: Review) => void;
	busy: boolean;
};
const Context = createContext<Actions | null>(null);
export function useActions() {
	const state = useContext(Context);
	if (!state) throw new Error("An action needs its transaction provider.");
	return state;
}

type Snapshot<T> = { identity: string; refreshed: Shell["refreshed"] } & (
	| { data: T; error?: never }
	| { error: string; data?: never }
);
export function useContract<T>(
	identity: string | undefined,
	operation: (reads: Reads, client: PublicClient) => Promise<T>,
) {
	const { reads, now, publicClient } = useActions();
	const { refreshed } = useShell();
	const [snapshot, setSnapshot] = useState<Snapshot<T>>();
	const load = useEffectEvent(operation);
	useEffect(() => {
		if (!reads || !publicClient || identity === undefined || now === undefined)
			return;
		let current = true;
		refreshed(() => load(reads, publicClient)).then(
			(data) => {
				if (current) setSnapshot({ identity, refreshed, data });
			},
			(cause) => {
				if (current)
					setSnapshot({ identity, refreshed, error: problem(cause) });
			},
		);
		return () => {
			current = false;
		};
	}, [reads, publicClient, identity, refreshed, now]);
	return snapshot?.refreshed === refreshed && snapshot.identity === identity
		? snapshot
		: undefined;
}

export function ActionsProvider({ children }: { children: ReactNode }) {
	return (
		<WalletProvider>
			<Transactions>{children}</Transactions>
		</WalletProvider>
	);
}

const BLOCK_REFRESH_MS = 12_000;

function Transactions({ children }: { children: ReactNode }) {
	const { config, refreshed, refresh, content } = useShell();
	const { location } = useRouter();
	const { session, chain } = useWallet();
	const latest = useRef(session);
	useLayoutEffect(() => {
		latest.current = session;
	}, [session]);
	const publicClient = useMemo(
		() =>
			chain
				? createPublicClient({
						chain,
						transport: http(chain.rpcUrls.default.http[0]),
					})
				: undefined,
		[chain],
	);
	const reads = useMemo(
		() =>
			publicClient
				? createContractReads({ publicClient, deployment: config })
				: undefined,
		[publicClient, config],
	);
	const [clock, setClock] = useState<{
		refreshed: Shell["refreshed"];
		time: bigint;
	}>();
	const [review, setReview] = useState<Review>();
	const [progress, setProgress] = useState("");
	const [failure, setFailure] = useState("");
	const [partial, setPartial] = useState(false);
	const [hash, setHash] = useState<TransactionHash>();
	const [receipt, setReceipt] = useState<TransactionReceipt>();
	const [hidden, setHidden] = useState(false);
	const locked = useRef(false);
	useEffect(() => {
		if (!publicClient) return;
		let current = true;
		const update = () =>
			refreshed(() => publicClient.getBlock({ blockTag: "latest" })).then(
				(block) => {
					if (current) setClock({ refreshed, time: block.timestamp });
				},
				() => {
					if (current) setClock(undefined);
				},
			);
		void update();
		const id = window.setInterval(update, BLOCK_REFRESH_MS);
		return () => {
			current = false;
			window.clearInterval(id);
		};
	}, [publicClient, refreshed]);

	function close() {
		if (locked.current) {
			setHidden(true);
			return;
		}
		setReview(undefined);
		setHash(undefined);
		setReceipt(undefined);
		setFailure("");
		setPartial(false);
		setHidden(false);
	}
	const dismissOnNavigation = useEffectEvent(close);
	useEffect(() => {
		if (location) dismissOnNavigation();
	}, [location]);
	async function confirm() {
		if (
			!review ||
			!reads ||
			!publicClient ||
			locked.current ||
			hash ||
			receipt ||
			failure
		)
			return;
		locked.current = true;
		setProgress("Checking signer and network…");
		let submitted = false;
		const verifyTarget = async () => {
			const { claim } = review;
			if (!claim) return;
			const [[live], revision] = await Promise.all([
				reads.claim(claim.claimId),
				reads.revision(claim.claimId, claim.currentRevision),
			]);
			assertClaimTarget(claim, live, revision.content);
		};
		try {
			await authorizeReview(
				review.session,
				() => latest.current,
				async () => {
					await verifyTarget();
					if (review.documents?.length) {
						setProgress("Publishing public documents…");
						setPartial(!(await publishDocuments(content, review.documents)));
						await verifyTarget();
					}
					await review.beforeSigning?.();
				},
			);
			setProgress(
				review.session.kind === "synthetic"
					? "Sending from synthetic account…"
					: "Confirm in your wallet…",
			);
			const tx = await submitPreparedCall({
				publicClient,
				walletClient: review.session.client,
				call: review.call,
			});
			submitted = true;
			setHash(tx.hash);
			setProgress("Submitted. Waiting for inclusion…");
			const mined = await tx.waitForReceipt();
			if (mined.status !== "success")
				setFailure("Transaction reverted. Network fees may still be charged.");
			else setReceipt(mined);
			refresh();
		} catch (cause) {
			const reason =
				cause instanceof BaseError ? cause.shortMessage : problem(cause);
			setFailure(
				submitted
					? `Receipt not confirmed. Check the hash before resubmitting. ${reason}`
					: reason,
			);
		} finally {
			locked.current = false;
			setProgress("");
			setHidden(false);
		}
	}
	const context: Actions = {
		reads,
		publicClient,
		now: clock?.refreshed === refreshed ? clock.time : undefined,
		busy: !!review,
		open: (next) => {
			const unique = new Map(next.documents?.map((doc) => [doc.cid, doc]));
			setReview(
				(prior) => prior ?? { ...next, documents: [...unique.values()] },
			);
		},
	};
	return (
		<Context.Provider value={context}>
			{children}
			{review &&
				(hidden ? (
					<Button onClick={() => setHidden(false)}>
						View pending transaction
					</Button>
				) : (
					<Dialog
						title={review.title}
						open
						onClose={close}
						footer={
							progress ? (
								<Button onClick={close}>Keep waiting in background</Button>
							) : receipt || failure ? (
								<Button onClick={close}>Done</Button>
							) : (
								<>
									<Button onClick={close}>Back</Button>
									<Button variant="primary" onClick={confirm}>
										Confirm transaction
									</Button>
								</>
							)
						}
					>
						<div className="stack">
							{receipt ? (
								<Notice tone="positive" title="Transaction confirmed" live>
									<p>
										Included in block {String(receipt.blockNumber)}. Indexed
										views may lag.
									</p>
									{typeof review.result === "function"
										? review.result(receipt)
										: review.result}
								</Notice>
							) : null}
							{failure && <p role="alert">{failure}</p>}
							{progress && <p role="status">{progress}</p>}
							{hash && (
								<p>
									Transaction <Hash value={hash} full />
								</p>
							)}
							{partial && (
								<Notice tone="caution" title="Limited availability">
									Not all copies were pinned. Keep a local copy of your
									documents.
								</Notice>
							)}
							{!receipt && (
								<>
									<DefinitionList
										compact
										items={[
											{
												term:
													review.session.kind === "synthetic"
														? syntheticLabel
														: "Signer",
												detail: (
													<Hash
														full
														value={review.session.client.account.address}
													/>
												),
											},
											{
												term: "Network",
												detail: `${review.session.client.chain.name} · ${review.session.client.chain.id}`,
											},
											{
												term: "Contract",
												detail: <Hash full value={review.call.address} />,
											},
											{
												term: "Send now",
												detail: (
													<>
														<EthAmount wei={review.call.value ?? 0n} /> plus
														network fees
													</>
												),
											},
										]}
									/>
									{review.review}
									{!!review.documents?.length && (
										<Notice tone="caution" title="Public before signing">
											Documents go to public gateways first. They can remain
											readable even if you reject the transaction. Do not
											include private information.
											<details>
												<summary>
													Content identifiers ({review.documents.length})
												</summary>
												{review.documents.map(({ cid }) => (
													<p key={cid}>
														<Hash full value={cid} />
													</p>
												))}
											</details>
										</Notice>
									)}
									<p>Once included, this action cannot be undone.</p>
								</>
							)}
						</div>
					</Dialog>
				))}
		</Context.Provider>
	);
}

export function Action({
	label,
	claim,
	children,
	build,
	primary = false,
	disabled = false,
}: {
	label: string;
	claim?: Claim | undefined;
	children?: ReactNode;
	build: Build;
	primary?: boolean;
	disabled?: boolean;
}) {
	const { config } = useShell();
	const { session, choose } = useWallet();
	const { open, reads, now, busy } = useActions();
	const [error, setError] = useState("");
	const [preparing, setPreparing] = useState(false);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!session) {
			choose();
			return;
		}
		if (!reads || now === undefined || busy || preparing || disabled) return;
		setPreparing(true);
		setError("");
		try {
			const plan = await build({
				deployment: config,
				reads,
				account: session.client.account.address,
				data: new FormData(event.currentTarget),
				now,
			});
			if (mounted.current) open({ ...plan, session, title: label, claim });
		} catch (cause) {
			setError(problem(cause));
		} finally {
			setPreparing(false);
		}
	}
	return (
		<form aria-label={label} onSubmit={submit}>
			{children}
			{error && <p role="alert">{error}</p>}
			{session && now === undefined && (
				<p role="status">
					Waiting for the chain clock. Check your connection if this persists.
				</p>
			)}
			{session ? (
				<Button
					type="submit"
					variant={primary ? "primary" : "secondary"}
					disabled={preparing || busy || disabled || now === undefined}
				>
					{preparing ? "Preparing…" : label}
				</Button>
			) : (
				<Button onClick={choose}>
					Connect wallet to {label.toLowerCase()}
				</Button>
			)}
		</form>
	);
}
