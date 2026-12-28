import type {
	AppealChain,
	AppealLevel,
	AppealPosition,
	Challenge,
	ClaimDetail,
	Pool,
	RelevanceRound,
} from "@truth-post/sdk";
import type { ComponentType, ReactNode } from "react";
import type { RouteDefinition } from "../router/Router.tsx";

type AppealContext = {
	detail: ClaimDetail;
	round: RelevanceRound;
	chain: AppealChain;
	level: AppealLevel;
};

/** Props each action slot receives: the read model the surrounding page is showing. */
export type SlotProps = {
	"header.wallet": Record<string, never>;
	"pool.actions": { pool: Pool };
	"pool.curator": { pool: Pool };
	"claim.actions": { detail: ClaimDetail };
	"challenge.actions": { detail: ClaimDetail; challenge: Challenge };
	"round.actions": { detail: ClaimDetail; round: RelevanceRound };
	"appeal.actions": AppealContext;
	"appeal.position": AppealContext & { position: AppealPosition };
};

export type SlotName = keyof SlotProps;

/**
 * What `src/actions/index.ts` registers with the shell. `ActionProvider` in `actionMount.tsx`
 * wraps the application in `Provider`; `withActionRoutes` places `routes` after the reading
 * routes; `Slot` renders each panel in the labelled region of its slot, and nothing for a slot
 * without one.
 */
export type ActionExtension = {
	Provider?: ComponentType<{ children: ReactNode }>;
	routes?: readonly RouteDefinition[];
	panels?: { [Name in SlotName]?: ComponentType<SlotProps[Name]> };
};
