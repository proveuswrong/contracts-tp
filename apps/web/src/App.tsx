import { FEED_VIEWS, type FeedView } from "@truth-post/sdk";
import type { ReactNode } from "react";
import {
	type RouteDefinition,
	RouterProvider,
	useMatchedRoute,
} from "./router/Router.tsx";
import {
	FEED_PAGE,
	PAGE_TITLE,
	PATTERN,
	type ReadingPage,
	SITE_NAME,
} from "./routes.ts";
import { RUNTIME_CONFIG_HINT, RUNTIME_CONFIG_PATH } from "./runtimeConfig.ts";
import { ActionProvider, withActionRoutes } from "./shell/actionMount.tsx";
import { Layout } from "./shell/Layout.tsx";
import { type ConfigState, ShellProvider } from "./shell/ShellContext.tsx";
import { Notice, ToastProvider } from "./ui/index.ts";
import { ClaimPage } from "./views/claim/ClaimPage.tsx";
import { DirectoryPage } from "./views/DirectoryPage.tsx";
import { FeedPage } from "./views/FeedPage.tsx";
import { PoolHealthPage, StatusPage } from "./views/HealthPages.tsx";
import { PoliciesPage } from "./views/PoliciesPage.tsx";
import { RoundPage } from "./views/RoundPage.tsx";

function readingRoute(
	id: ReadingPage,
	Component: RouteDefinition["Component"],
): RouteDefinition {
	return { id, pattern: PATTERN[id], title: PAGE_TITLE[id], Component };
}

const MAIN_FEED: FeedView = "main";

function feedRoute(view: FeedView): RouteDefinition {
	return readingRoute(FEED_PAGE[view], (props) => (
		<FeedPage view={view} {...props} />
	));
}

const READING_ROUTES: readonly RouteDefinition[] = [
	readingRoute("directory", DirectoryPage),
	...FEED_VIEWS.filter((view) => view !== MAIN_FEED).map(feedRoute),
	readingRoute("claim", ClaimPage),
	readingRoute("round", RoundPage),
	readingRoute("policies", PoliciesPage),
	readingRoute("health", PoolHealthPage),
	readingRoute("status", StatusPage),
];
const FEED_ROUTE = feedRoute(MAIN_FEED);

const ROUTES = withActionRoutes(READING_ROUTES, FEED_ROUTE);
const NAV_ROUTES = ROUTES.filter((route) => route.nav);

const NOT_FOUND_TITLE = "Page not found";

function NotFoundPage() {
	return (
		<Notice tone="neutral" title={NOT_FOUND_TITLE}>
			<p>There is no page at this address.</p>
		</Notice>
	);
}

function Routed() {
	const matched = useMatchedRoute(ROUTES);
	const title = matched?.route.title ?? NOT_FOUND_TITLE;
	return (
		<Layout title={title} nav={NAV_ROUTES}>
			{matched ? (
				<matched.route.Component
					params={matched.params}
					query={matched.query}
				/>
			) : (
				<NotFoundPage />
			)}
		</Layout>
	);
}

function ConfigurationProblem({ state }: { state: ConfigState }) {
	if (state.status === "loading") {
		return (
			<p className="page meta" role="status">
				Loading deployment configuration…
			</p>
		);
	}
	return (
		<main className="page">
			<h1 className="masthead__title">{SITE_NAME}</h1>
			<Notice tone="negative" title="Deployment configuration unavailable" live>
				<p>
					The application could not load a valid{" "}
					<code>{RUNTIME_CONFIG_PATH}</code>, so it does not know which chain,
					indexers or gateways to read from.
				</p>
				<p>{state.status === "error" ? state.message : null}</p>
				<p>{RUNTIME_CONFIG_HINT}</p>
			</Notice>
		</main>
	);
}

export function App(): ReactNode {
	return (
		<RouterProvider>
			<ToastProvider>
				<ShellProvider
					fallback={(state) => <ConfigurationProblem state={state} />}
				>
					<ActionProvider>
						<Routed />
					</ActionProvider>
				</ShellProvider>
			</ToastProvider>
		</RouterProvider>
	);
}
