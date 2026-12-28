import { type ReactNode, useEffect, useRef } from "react";
import { Link, type RouteDefinition, useRouter } from "../router/Router.tsx";
import { PAGE_TITLE, PATTERN, SITE_NAME } from "../routes.ts";
import { Notice } from "../ui/index.ts";
import { Slot } from "./actionMount.tsx";
import { useShell } from "./ShellContext.tsx";
import { ThemeSwitch } from "./ThemeSwitch.tsx";

const MAIN_ID = "main";

function SimulationNotices() {
	const { developmentAdapters } = useShell().config;
	if (!developmentAdapters.arbitrator && !developmentAdapters.randomness)
		return null;
	return (
		<Notice tone="caution" title="Simulated adjudication">
			{developmentAdapters.arbitrator ? (
				<p>
					This deployment uses a development mock arbitrator that anyone can
					drive. Every accuracy ruling shown here is simulated and is not
					decentralized adjudication.
				</p>
			) : null}
			{developmentAdapters.randomness ? (
				<p>
					Curator drafts use block-hash randomness, which a block producer can
					bias, so juror selection is not a secure random draw.
				</p>
			) : null}
		</Notice>
	);
}

function DeploymentNotice() {
	const { config } = useShell();
	if (!config.deprecated) return null;
	return (
		<Notice tone="caution" title="Deprecated deployment">
			<p>
				This deployment is deprecated. Its records stay readable, but new
				activity should use its successor.
			</p>
		</Notice>
	);
}

function useRouteAnnouncement(title: string) {
	const { location } = useRouter();
	const mainRef = useRef<HTMLElement>(null);
	const announcedPath = useRef(location.pathname);
	useEffect(() => {
		document.title = `${title} · ${SITE_NAME}`;
	}, [title]);
	useEffect(() => {
		const navigated = announcedPath.current !== location.pathname;
		announcedPath.current = location.pathname;
		if (navigated && !location.hash) mainRef.current?.focus();
	}, [location.pathname, location.hash]);
	return mainRef;
}

export function Layout({
	title,
	nav,
	children,
}: {
	title: string;
	nav: readonly RouteDefinition[];
	children: ReactNode;
}) {
	const { config } = useShell();
	const { location } = useRouter();
	const mainRef = useRouteAnnouncement(title);
	return (
		<>
			<a className="skip-link" href={`#${MAIN_ID}`}>
				Skip to content
			</a>
			<div className="page">
				<header className="masthead">
					<div className="masthead__row">
						<p className="masthead__title">
							<Link to={PATTERN.directory}>{SITE_NAME}</Link>
						</p>
						<div className="masthead__tools">
							<ThemeSwitch />
							<Slot name="header.wallet" props={{}} />
						</div>
					</div>
					<p className="masthead__tagline">
						Bonded claims, open to challenge. Confidence measures exposure, not
						truth.
					</p>
					<nav className="primary-nav" aria-label="Primary">
						<ul>
							<li>
								<Link
									to={PATTERN.directory}
									current={location.pathname === PATTERN.directory}
								>
									{PAGE_TITLE.directory}
								</Link>
							</li>
							{nav.map((route) => (
								<li key={route.id}>
									<Link
										to={route.pattern}
										current={location.pathname === route.pattern}
									>
										{route.nav?.label}
									</Link>
								</li>
							))}
							<li>
								<Link
									to={PATTERN.status}
									current={location.pathname === PATTERN.status}
								>
									{PAGE_TITLE.status}
								</Link>
							</li>
						</ul>
					</nav>
				</header>
				<div className="banner-stack">
					<SimulationNotices />
					<DeploymentNotice />
				</div>
				<main id={MAIN_ID} ref={mainRef} tabIndex={-1}>
					{children}
				</main>
				<footer className="site-footer">
					<p>
						{config.label ?? "Unnamed deployment"} ·{" "}
						{config.profile === "development"
							? "Development profile"
							: "Reference profile"}{" "}
						· chain {config.chainId}
					</p>
					<p>
						Deployment{" "}
						<code className="hash hash--full">{config.deploymentId}</code>
					</p>
					<p>
						The reference profile's pool parameters are illustrative, not
						validated economics.
					</p>
				</footer>
			</div>
		</>
	);
}
