import {
	type AnchorHTMLAttributes,
	type ComponentType,
	createContext,
	type MouseEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { matchPath, type RouteParams } from "./path.ts";

export type RouteProps = { params: RouteParams; query: URLSearchParams };

export type RouteDefinition = {
	id: string;
	pattern: string;
	title: string;
	nav?: { label: string };
	Component: ComponentType<RouteProps>;
};

type Location = { pathname: string; search: string; hash: string };

type RouterState = {
	location: Location;
	navigate: (to: string, options?: { replace?: boolean }) => void;
};

const RouterContext = createContext<RouterState | null>(null);

function currentLocation(): Location {
	const { pathname, search, hash } = window.location;
	return { pathname, search, hash };
}

export function RouterProvider({ children }: { children: ReactNode }) {
	const [location, setLocation] = useState(currentLocation);

	useEffect(() => {
		const onPopState = () => setLocation(currentLocation());
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, []);

	const navigate = useCallback(
		(to: string, options: { replace?: boolean } = {}) => {
			if (options.replace) window.history.replaceState(null, "", to);
			else window.history.pushState(null, "", to);
			setLocation(currentLocation());
		},
		[],
	);

	const state = useMemo(() => ({ location, navigate }), [location, navigate]);
	return (
		<RouterContext.Provider value={state}>{children}</RouterContext.Provider>
	);
}

export function useRouter(): RouterState {
	const state = useContext(RouterContext);
	if (!state) throw new Error("useRouter must be used inside RouterProvider");
	return state;
}

export type MatchedRoute = {
	route: RouteDefinition;
	params: RouteParams;
	query: URLSearchParams;
};

export function useMatchedRoute(
	routes: readonly RouteDefinition[],
): MatchedRoute | null {
	const { location } = useRouter();
	return useMemo(() => {
		for (const route of routes) {
			const params = matchPath(route.pattern, location.pathname);
			if (params)
				return { route, params, query: new URLSearchParams(location.search) };
		}
		return null;
	}, [routes, location.pathname, location.search]);
}

const PRIMARY_BUTTON = 0;

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
	return (
		event.button === PRIMARY_BUTTON &&
		!event.metaKey &&
		!event.ctrlKey &&
		!event.shiftKey &&
		!event.altKey &&
		!event.defaultPrevented
	);
}

type LinkProps = Omit<
	AnchorHTMLAttributes<HTMLAnchorElement>,
	"href" | "download"
> & {
	to: string;
	current?: boolean;
};

export function Link({ to, current, onClick, children, ...rest }: LinkProps) {
	const { navigate } = useRouter();
	const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event);
		if (!isPlainLeftClick(event) || rest.target) return;
		event.preventDefault();
		navigate(to);
	};
	return (
		<a
			href={to}
			onClick={handleClick}
			aria-current={current ? "page" : undefined}
			{...rest}
		>
			{children}
		</a>
	);
}
