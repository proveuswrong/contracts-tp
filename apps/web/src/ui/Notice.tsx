import { type ReactNode, useId } from "react";
import { HeadingLevelContext, useSubheadingLevel } from "./headingLevel.ts";
import { type Tone, toneClass } from "./Tone.ts";

type NoticeProps = {
	tone: Tone;
	title: string;
	children?: ReactNode;
	live?: boolean;
};

export function Notice({ tone, title, children, live = false }: NoticeProps) {
	const titleId = useId();
	const level = useSubheadingLevel();
	const Heading = `h${level}` as const;
	return (
		<section
			className={`notice ${toneClass(tone)}`}
			aria-labelledby={titleId}
			role={live ? "status" : undefined}
		>
			<Heading id={titleId} className="notice__title">
				{title}
			</Heading>
			{children === undefined ? null : (
				<div className="notice__body">
					<HeadingLevelContext.Provider value={level}>
						{children}
					</HeadingLevelContext.Provider>
				</div>
			)}
		</section>
	);
}
