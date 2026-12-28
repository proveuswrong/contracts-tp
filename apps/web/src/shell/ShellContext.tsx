import type { ContentClient } from "@truth-post/content";
import {
	type DeploymentConfig,
	parseDeploymentConfig,
	type ReadRequirement,
	type ReadSource,
	readWithFailover,
	type Sourced,
	type SourceHandle,
} from "@truth-post/sdk";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	contentClient,
	type GatewayInfo,
	gateways,
	indexerHandles,
} from "../data/sources.ts";
import { RUNTIME_CONFIG_PATH } from "../runtimeConfig.ts";

/** `read` and `refreshed` change identity on every `refresh()`, so effects that use them rerun. */
export type Shell = {
	config: DeploymentConfig;
	read: <T>(
		operation: (source: ReadSource) => Promise<T>,
		requirement?: ReadRequirement,
	) => Promise<Sourced<T>>;
	refreshed: <T>(task: () => Promise<T>) => Promise<T>;
	content: ContentClient;
	refresh: () => void;
	sources: readonly SourceHandle<ReadSource>[];
	gateways: readonly GatewayInfo[];
	gatewayLabel: (gatewayId: string) => string;
};

const ShellContext = createContext<Shell | null>(null);

const ANY_SOURCE: ReadRequirement = { indexerOnly: false };

function createShell(
	config: DeploymentConfig,
	refresh: () => void,
): Omit<Shell, "read" | "refreshed"> {
	const sources = indexerHandles(config);
	const gatewayList = gateways(config);
	return {
		gateways: gatewayList,
		gatewayLabel: (gatewayId) =>
			gatewayList.find((gateway) => gateway.id === gatewayId)?.label ??
			gatewayId,
		config,
		sources,
		content: contentClient(config),
		refresh,
	};
}

export type ConfigState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "ready"; config: DeploymentConfig };

async function loadConfig(): Promise<DeploymentConfig> {
	const response = await fetch(RUNTIME_CONFIG_PATH, { cache: "no-store" });
	const body: unknown = await response.json().catch(() => null);
	if (!response.ok) {
		const detail =
			body && typeof body === "object" && "error" in body
				? String(body.error)
				: response.statusText;
		throw new Error(`${RUNTIME_CONFIG_PATH} is unavailable: ${detail}`);
	}
	return parseDeploymentConfig(body);
}

function nextGeneration(): Shell["refreshed"] {
	return (task) => task();
}

export function ShellProvider({
	children,
	fallback,
}: {
	children: ReactNode;
	fallback: (state: ConfigState) => ReactNode;
}) {
	const [state, setState] = useState<ConfigState>({ status: "loading" });
	const [refreshed, setRefreshed] = useState(nextGeneration);
	const refresh = useCallback(() => setRefreshed(nextGeneration), []);

	useEffect(() => {
		loadConfig().then(
			(config) => setState({ status: "ready", config }),
			(error: unknown) =>
				setState({
					status: "error",
					message: error instanceof Error ? error.message : String(error),
				}),
		);
	}, []);

	const config = state.status === "ready" ? state.config : null;
	const base = useMemo(
		() => (config ? createShell(config, refresh) : null),
		[config, refresh],
	);
	const shell = useMemo<Shell | null>(
		() =>
			base && {
				...base,
				read: (operation, requirement = ANY_SOURCE) =>
					refreshed(() =>
						readWithFailover(base.sources, operation, requirement),
					),
				refreshed,
			},
		[base, refreshed],
	);
	if (!shell) return <>{fallback(state)}</>;
	return (
		<ShellContext.Provider value={shell}>{children}</ShellContext.Provider>
	);
}

export function useShell(): Shell {
	const shell = useContext(ShellContext);
	if (!shell) throw new Error("useShell must be used inside ShellProvider");
	return shell;
}
