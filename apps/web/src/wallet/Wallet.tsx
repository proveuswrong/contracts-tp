import { createTruthPostChain, type DeploymentConfig } from "@truth-post/sdk";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { type Address, type Chain, isAddressEqual } from "viem";
import { useShell, useToast } from "../shell/index.ts";
import { Button, Dialog, Field, Hash, Notice } from "../ui/index.ts";
import {
	connectInjected,
	isDevelopment,
	type Session,
	syntheticAccounts,
} from "./connect.ts";

type Wallet = {
	chain: Chain | undefined;
	development: boolean;
	session: Session | undefined;
	account: Address | undefined;
	choose: () => void;
};
const Context = createContext<Wallet | null>(null);

export function useWallet() {
	const wallet = useContext(Context);
	if (!wallet) throw new Error("A wallet action needs the wallet provider.");
	return wallet;
}

const events = ["accountsChanged", "chainChanged", "disconnect"] as const;
type ConnectionEvent = (typeof events)[number];
type Injected = Parameters<typeof connectInjected>[1] & {
	on?: (event: ConnectionEvent, listener: () => void) => void;
	removeListener?: (event: ConnectionEvent, listener: () => void) => void;
};
function injected() {
	return (window as Window & { ethereum?: Injected }).ethereum;
}

function role(config: DeploymentConfig, address: Address) {
	const match = config.developmentAccounts?.find((entry) =>
		isAddressEqual(entry.address, address),
	);
	return match ? `#${match.index} · ${match.label}` : "Local account";
}

export function WalletProvider({ children }: { children: ReactNode }) {
	const { config } = useShell();
	const toast = useToast();
	const [session, setSession] = useState<Session>();
	const [open, setOpen] = useState(false);
	const chain = useMemo(
		() =>
			config.rpcUrl
				? createTruthPostChain(config.chainId, config.rpcUrl)
				: undefined,
		[config],
	);
	const wallet = useMemo(
		() => ({
			chain,
			development:
				config.profile === "development" && !!chain && isDevelopment(chain),
			session,
			account: session?.client.account.address,
			choose: () => setOpen(true),
		}),
		[config.profile, chain, session],
	);

	useEffect(() => {
		const provider = injected();
		if (
			session?.kind !== "injected" ||
			!provider?.on ||
			!provider.removeListener
		)
			return;
		const disconnect = () => {
			setSession(undefined);
			toast.show(
				"caution",
				"Wallet changed. Reconnect to review actions with the new account or network.",
			);
		};
		for (const event of events) provider.on(event, disconnect);
		return () => {
			for (const event of events) provider.removeListener?.(event, disconnect);
		};
	}, [session, toast]);

	return (
		<Context.Provider value={wallet}>
			{children}
			{open && (
				<Chooser
					onClose={() => setOpen(false)}
					select={(next) => {
						setSession(next);
						setOpen(false);
					}}
				/>
			)}
		</Context.Provider>
	);
}

export const syntheticLabel = "Synthetic · test funds";

export function WalletMenu() {
	const { session, account, choose } = useWallet();
	if (!session || !account)
		return <Button onClick={choose}>Connect wallet</Button>;
	const kind = session.kind === "synthetic" ? syntheticLabel : "Wallet";
	return (
		<Button onClick={choose} title={account} aria-label="Switch account">
			{kind} · <Hash value={account} />
		</Button>
	);
}

function Chooser({
	onClose,
	select,
}: {
	onClose: () => void;
	select: (session: Session | undefined) => void;
}) {
	const { config } = useShell();
	const { session, chain, development, account } = useWallet();
	const [options, setOptions] = useState<Session[]>();
	const [localError, setLocalError] = useState("");
	const [connecting, setConnecting] = useState(false);
	const [error, setError] = useState("");
	const provider = injected();
	const waiting = useRef(false);
	useEffect(
		() => () => {
			waiting.current = false;
		},
		[],
	);
	useEffect(() => {
		if (!chain || !development) return;
		let active = true;
		syntheticAccounts(chain).then(
			(accounts) => {
				if (!active) return;
				setOptions(accounts);
				if (!accounts.length)
					setLocalError("The local node has no unlocked synthetic accounts.");
			},
			(cause) => {
				if (active)
					setLocalError(
						cause instanceof Error
							? cause.message
							: "The local chain did not respond.",
					);
			},
		);
		return () => {
			active = false;
		};
	}, [chain, development]);

	async function connect() {
		if (!chain || !provider) return;
		waiting.current = true;
		setConnecting(true);
		setError("");
		try {
			const connected = await connectInjected(chain, provider);
			if (waiting.current) select(connected);
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: "Connection declined. Try again in your wallet.",
			);
			setConnecting(false);
		}
	}

	return (
		<Dialog
			title={session ? "Switch account" : "Connect wallet"}
			open
			onClose={onClose}
		>
			{account && (
				<p>
					Connected as <code>{account}</code>
				</p>
			)}
			{!chain ? (
				<Notice tone="caution" title="Reading only">
					The deployment has no configured chain endpoint. Connecting cannot
					enable writes here.
				</Notice>
			) : (
				<>
					<p>
						Reading is free of wallet requests. To sign, connect on {chain.name}{" "}
						(chain {chain.id}).
					</p>
					{development && (
						<Notice tone="caution" title="Synthetic accounts · test funds only">
							<p>Anyone can use these local accounts. Never send real funds.</p>
							{localError ? (
								<p role="alert">{localError}</p>
							) : (
								<Field
									label="Synthetic account"
									hint="Selecting a role switches accounts immediately."
								>
									{(control) => (
										<select
											{...control}
											value={session?.kind === "synthetic" ? account : ""}
											disabled={!options || connecting}
											onChange={(event) =>
												select(
													options?.find(
														(item) =>
															item.client.account.address ===
															event.currentTarget.value,
													),
												)
											}
										>
											<option value="" disabled>
												{options
													? "Choose a role"
													: "Checking the local network…"}
											</option>
											{options?.map(({ client }) => (
												<option
													key={client.account.address}
													value={client.account.address}
												>
													{role(config, client.account.address)} ·{" "}
													{client.account.address}
												</option>
											))}
										</select>
									)}
								</Field>
							)}
						</Notice>
					)}
					{provider ? (
						<Button onClick={connect} disabled={connecting}>
							{connecting ? "Waiting for wallet…" : "Use injected wallet"}
						</Button>
					) : (
						<p>
							No injected wallet detected. Open this page in a wallet-enabled
							browser to use your own account.
						</p>
					)}
					{error && <p role="alert">{error}</p>}
				</>
			)}
			{session && (
				<Button onClick={() => select(undefined)} disabled={connecting}>
					Disconnect
				</Button>
			)}
		</Dialog>
	);
}
