import { type ReactNode, useId } from "react";
import { HeadingLevelContext } from "./headingLevel.ts";

type SectionProps = {
	title: string;
	level?: 2 | 3;
	children: ReactNode;
	id?: string;
	aside?: ReactNode;
};

export function Section({
	title,
	level = 2,
	children,
	id,
	aside,
}: SectionProps) {
	const headingId = useId();
	const Heading = `h${level}` as const;
	return (
		<section
			className={`section section--level${level}`}
			aria-labelledby={headingId}
			id={id}
		>
			<header className="section__header">
				<Heading id={headingId} className="section__title">
					{title}
				</Heading>
				{aside}
			</header>
			<HeadingLevelContext.Provider value={level}>
				{children}
			</HeadingLevelContext.Provider>
		</section>
	);
}
