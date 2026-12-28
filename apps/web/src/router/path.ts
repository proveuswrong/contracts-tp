export type RouteParams = Readonly<Record<string, string>>;

const PARAM_PREFIX = ":";
const SEPARATOR = "/";

function segments(path: string): string[] {
	return path.split(SEPARATOR).filter((segment) => segment.length > 0);
}

function decodeSegment(value: string): string | null {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
}

function parameterName(part: string): string | null {
	return part.startsWith(PARAM_PREFIX) ? part.slice(PARAM_PREFIX.length) : null;
}

export function matchPath(
	pattern: string,
	pathname: string,
): RouteParams | null {
	const expected = segments(pattern);
	const actual = segments(pathname);
	if (expected.length !== actual.length) return null;
	const captured: [string, string][] = [];
	for (const [index, part] of expected.entries()) {
		const value = actual[index] as string;
		const name = parameterName(part);
		if (name === null) {
			if (part !== value) return null;
			continue;
		}
		const decoded = decodeSegment(value);
		if (decoded === null) return null;
		captured.push([name, decoded]);
	}
	return Object.fromEntries(captured);
}

export function buildPath(pattern: string, params: RouteParams = {}): string {
	const built = segments(pattern).map((part) => {
		const name = parameterName(part);
		if (name === null) return part;
		if (!Object.hasOwn(params, name))
			throw new Error(`missing route parameter "${name}" for ${pattern}`);
		return encodeURIComponent(params[name] as string);
	});
	return SEPARATOR + built.join(SEPARATOR);
}
