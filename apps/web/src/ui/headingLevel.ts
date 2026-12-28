import { createContext, useContext } from "react";

export type HeadingLevel = 1 | 2 | 3 | 4;

const SUBHEADING: Record<HeadingLevel, HeadingLevel> = {
	1: 2,
	2: 3,
	3: 4,
	4: 4,
};

/** The level of the nearest enclosing heading; the page title is level 1. */
export const HeadingLevelContext = createContext<HeadingLevel>(1);

/** The heading level for a titled block placed inside the current one. */
export function useSubheadingLevel(): HeadingLevel {
	return SUBHEADING[useContext(HeadingLevelContext)];
}
