import { test as base, expect, type Page } from "@playwright/test";
import type { GatewayFaultPatch } from "@truth-post/content/gateway";
import {
	type DeploymentConfig,
	decodeWireJson,
	type FaultConfig,
	INDEXER_ROUTES,
} from "@truth-post/sdk";
import {
	getSyntheticAccount,
	STACK_HOST,
	STACK_PORTS,
	type StackPorts,
	type StackUrls,
	SYNTHETIC_ACCOUNTS,
	type SyntheticAccount,
	type SyntheticAccountId,
} from "@truth-post/stack/config";
import {
	type GatewayFaultResponse,
	resetGatewayFaults,
	resetIndexerFaults,
	setGatewayFaults,
	setIndexerFaults,
} from "@truth-post/stack/faults";
import { findFreePort } from "@truth-post/stack/ports";
import {
	advanceChainTime,
	getBlockNumber,
	revertChain,
	snapshotChain,
} from "@truth-post/stack/rpc";
import type { SeedManifest } from "@truth-post/stack/seed";
import {
	type BootedTempE2eStack,
	type BootTempE2eStackOptions,
	bootTempE2eStack,
	type E2eStackContext,
	readE2eStackContext,
} from "./global-setup.ts";

export type { E2eStackContext };
export { expect };

export type ServiceSlot = "primary" | "secondary";
export type ChainAdvanceResult = Awaited<ReturnType<typeof advanceChainTime>>;

export interface WalletFixture {
	readonly connectSynthetic: (
		idOrAddress: SyntheticAccountId | string,
	) => Promise<SyntheticAccount>;
	readonly disconnect: () => Promise<void>;
	readonly getAccount: (id: SyntheticAccountId) => SyntheticAccount;
}

export interface FaultsFixture {
	readonly setGateway: (
		target: ServiceSlot,
		patch: GatewayFaultPatch,
	) => Promise<GatewayFaultResponse>;
	readonly resetGateways: () => Promise<void>;
	readonly setIndexer: (
		target: ServiceSlot,
		patch: Partial<FaultConfig>,
	) => Promise<FaultConfig>;
	readonly resetIndexers: () => Promise<void>;
	readonly resetAll: () => Promise<void>;
}

export interface AdvanceTimeOptions {
	readonly blocks?: number;
	readonly waitForIndexers?: boolean;
	readonly timeoutMs?: number;
}

export interface ChainFixture {
	readonly advanceTime: (
		seconds: number,
		options?: AdvanceTimeOptions,
	) => Promise<ChainAdvanceResult>;
	readonly waitForIndexers: (timeoutMs?: number) => Promise<void>;
	readonly snapshot: () => Promise<string>;
	readonly revert: (snapshotId: string) => Promise<boolean>;
}

export type IsolatedStackOptions = Omit<
	BootTempE2eStackOptions,
	"ports" | "tempPrefix"
>;

export interface IsolatedStackHandle
	extends Omit<BootedTempE2eStack, "tmpDir"> {
	readonly baseURL: string;
	readonly faults: FaultsFixture;
	readonly chain: ChainFixture;
	readonly wallet: (page: Page) => WalletFixture;
}

const DEFAULT_INDEXER_SYNC_TIMEOUT_MS = 10_000;
const INDEXER_POLL_INTERVAL_MS = 100;
const MIN_FETCH_TIMEOUT_MS = 1;
const CONNECT_WALLET_BUTTON = "Connect wallet";
const SWITCH_ACCOUNT_BUTTON = "Switch account";
const STACK_PORT_KEYS = Object.keys(
	STACK_PORTS,
) as readonly (keyof StackPorts)[];

function resolveSlotUrl(
	pair: readonly [string, string],
	slot: ServiceSlot,
): string {
	const [primary, secondary] = pair;
	return slot === "primary" ? primary : secondary;
}

function resolveSyntheticAccount(
	idOrAddress: SyntheticAccountId | string,
): SyntheticAccount {
	const normalized = idOrAddress.toLowerCase();
	const matched = SYNTHETIC_ACCOUNTS.find(
		(account) =>
			account.id === idOrAddress ||
			account.label === idOrAddress ||
			account.address.toLowerCase() === normalized,
	);
	if (!matched) {
		throw new Error(`Unknown synthetic account: "${idOrAddress}".`);
	}
	return matched;
}

function createWalletHelper(page: Page): WalletFixture {
	const connectButton = () =>
		page.getByRole("button", { name: CONNECT_WALLET_BUTTON, exact: true });
	const switchButton = () =>
		page.getByRole("button", { name: SWITCH_ACCOUNT_BUTTON, exact: true });

	return {
		getAccount(id) {
			return getSyntheticAccount(id);
		},
		async connectSynthetic(idOrAddress) {
			const account = resolveSyntheticAccount(idOrAddress);
			const connect = connectButton();
			const switcher = switchButton();
			if (await connect.isVisible()) {
				await connect.click();
			} else {
				await switcher.click();
			}
			const select = page.getByLabel("Synthetic account", { exact: true });
			await expect(select).toBeEnabled();
			await select.selectOption(account.address);
			await expect(page.getByRole("dialog")).toBeHidden();
			await expect(switcher).toHaveAttribute("title", account.address);
			return account;
		},
		async disconnect() {
			const switcher = switchButton();
			if (!(await switcher.isVisible())) {
				return;
			}
			await switcher.click();
			await page
				.getByRole("button", { name: "Disconnect", exact: true })
				.click();
			await expect(connectButton()).toBeVisible();
		},
	};
}

function createFaultsHelper(urls: StackUrls): FaultsFixture {
	const resetGateways = async (): Promise<void> => {
		await Promise.all(urls.gateways.map((url) => resetGatewayFaults(url)));
	};
	const resetIndexers = async (): Promise<void> => {
		await Promise.all(urls.indexers.map((url) => resetIndexerFaults(url)));
	};
	return {
		setGateway(target, patch) {
			return setGatewayFaults(resolveSlotUrl(urls.gateways, target), patch);
		},
		resetGateways,
		setIndexer(target, patch) {
			return setIndexerFaults(resolveSlotUrl(urls.indexers, target), patch);
		},
		resetIndexers,
		async resetAll() {
			await Promise.all([resetGateways(), resetIndexers()]);
		},
	};
}

function createChainHelper(urls: StackUrls): ChainFixture {
	const waitForIndexers = async (
		timeoutMs: number = DEFAULT_INDEXER_SYNC_TIMEOUT_MS,
	): Promise<void> => {
		const targetBlock = BigInt(await getBlockNumber(urls.rpc));
		const deadline = Date.now() + timeoutMs;
		let lastStatuses: string[] = [];

		while (true) {
			const attemptTimeoutMs = Math.max(
				MIN_FETCH_TIMEOUT_MS,
				deadline - Date.now(),
			);
			const checks = await Promise.all(
				urls.indexers.map(async (indexerUrl) => {
					const healthUrl = `${indexerUrl}${INDEXER_ROUTES.health.path}`;
					try {
						const response = await fetch(healthUrl, {
							signal: AbortSignal.timeout(attemptTimeoutMs),
						});
						if (!response.ok) {
							return {
								synced: false,
								detail: `${indexerUrl}: HTTP ${response.status}`,
							};
						}
						const health = INDEXER_ROUTES.health.validateResponse(
							decodeWireJson(await response.text()),
						);
						const synced = health.healthy && health.headBlock >= targetBlock;
						return {
							synced,
							detail: `${health.indexerId} head=${health.headBlock} lag=${health.lagBlocks} healthy=${String(health.healthy)}`,
						};
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						return { synced: false, detail: `${indexerUrl}: ${message}` };
					}
				}),
			);

			if (checks.every((check) => check.synced)) {
				return;
			}
			lastStatuses = checks.map((check) => check.detail);
			const remainingMs = deadline - Date.now();
			if (remainingMs <= 0) {
				throw new Error(
					`Timed out waiting ${timeoutMs}ms for indexers to reach block ${targetBlock}: ${lastStatuses.join("; ")}`,
				);
			}
			await new Promise((resolve) =>
				setTimeout(resolve, Math.min(INDEXER_POLL_INTERVAL_MS, remainingMs)),
			);
		}
	};

	return {
		async advanceTime(seconds, options) {
			const result = await advanceChainTime(urls.rpc, seconds, options?.blocks);
			if (options?.waitForIndexers !== false) {
				await waitForIndexers(options?.timeoutMs);
			}
			return result;
		},
		waitForIndexers,
		snapshot() {
			return snapshotChain(urls.rpc);
		},
		revert(snapshotId) {
			return revertChain(urls.rpc, snapshotId);
		},
	};
}

async function allocateFreeStackPorts(): Promise<StackPorts> {
	const allocated = new Set<number>();
	while (allocated.size < STACK_PORT_KEYS.length) {
		allocated.add(await findFreePort(STACK_HOST));
	}
	const values = Array.from(allocated);
	return Object.fromEntries(
		STACK_PORT_KEYS.map((key, index) => [key, values[index]]),
	) as unknown as StackPorts;
}

export async function startIsolatedStack(
	options: IsolatedStackOptions = {},
): Promise<IsolatedStackHandle> {
	const booted = await bootTempE2eStack({
		ports: await allocateFreeStackPorts(),
		tempPrefix: "tp-e2e-isolated-",
		...options,
	});

	return {
		baseURL: booted.urls.web,
		urls: booted.urls,
		deployment: booted.deployment,
		seed: booted.seed,
		faults: createFaultsHelper(booted.urls),
		chain: createChainHelper(booted.urls),
		wallet: createWalletHelper,
		stop: booted.stop,
	};
}

interface WorkerFixtures {
	readonly stack: E2eStackContext;
	readonly seed: SeedManifest;
	readonly deployment: DeploymentConfig;
}

interface TestFixtures {
	readonly wallet: WalletFixture;
	readonly faults: FaultsFixture;
	readonly chain: ChainFixture;
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
	stack: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured first parameter.
		async ({}, use) => {
			await use(await readE2eStackContext());
		},
		{ scope: "worker" },
	],
	seed: [
		async ({ stack }, use) => {
			await use(stack.seed);
		},
		{ scope: "worker" },
	],
	deployment: [
		async ({ stack }, use) => {
			await use(stack.deployment);
		},
		{ scope: "worker" },
	],
	wallet: async ({ page }, use) => {
		await use(createWalletHelper(page));
	},
	faults: async ({ stack }, use) => {
		const helper = createFaultsHelper(stack.urls);
		try {
			await use(helper);
		} finally {
			await helper.resetAll();
		}
	},
	chain: async ({ stack }, use) => {
		await use(createChainHelper(stack.urls));
	},
});
