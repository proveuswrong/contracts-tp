import { type ComponentType, Fragment, type ReactNode, useId } from "react";
import { actionExtension } from "../actions/index.ts";
import type { RouteDefinition } from "../router/Router.tsx";
import type { SlotName, SlotProps } from "./extension.ts";

/**
 * The route table the router matches: reading routes, then action routes, then `catchAll`, the
 * pool feed pattern that would otherwise read an action path such as `/pools/new` as a pool.
 */
export function withActionRoutes(
	reading: readonly RouteDefinition[],
	catchAll: RouteDefinition,
): readonly RouteDefinition[] {
	return [...reading, ...(actionExtension.routes ?? []), catchAll];
}

export function ActionProvider({ children }: { children: ReactNode }) {
	const Provider = actionExtension.Provider ?? Fragment;
	return <Provider>{children}</Provider>;
}

const SLOT_LABEL: Record<SlotName, string> = {
	"header.wallet": "Wallet",
	"pool.actions": "Pool actions",
	"pool.curator": "Curator actions",
	"claim.actions": "Claim actions",
	"challenge.actions": "Challenge actions",
	"round.actions": "Round actions",
	"appeal.actions": "Appeal actions",
	"appeal.position": "Score position actions",
};

export function Slot<Name extends SlotName>({
	name,
	props,
}: {
	name: Name;
	props: SlotProps[Name];
}) {
	const labelId = useId();
	const Panel = actionExtension.panels?.[name] as
		| ComponentType<SlotProps[Name]>
		| undefined;
	if (!Panel) return null;
	if (name === "header.wallet") {
		return (
			<section
				className="slot slot--inline"
				aria-label={SLOT_LABEL[name]}
				data-slot={name}
			>
				<Panel {...props} />
			</section>
		);
	}
	return (
		<section className="slot" aria-labelledby={labelId} data-slot={name}>
			<h2 id={labelId} className="visually-hidden">
				{SLOT_LABEL[name]}
			</h2>
			<Panel {...props} />
		</section>
	);
}
