import { type ReactNode, useId } from "react";
import { type Tone, toneClass } from "./Tone.ts";

type NoticeProps = {
	tone: Tone;
	title: string;
	children?: ReactNode;
	live?: boolean;
};

export function Notice({ tone, title, children, live = false }: NoticeProps) {
	const titleId = useId();
	return (
		<section
			className={`notice ${toneClass(tone)}`}
			aria-labelledby={titleId}
			role={live ? "status" : undefined}
		>
			<h2 id={titleId} className="notice__title">
				{title}
			</h2>
			{children === undefined ? null : (
				<div className="notice__body">{children}</div>
			)}
		</section>
	);
}
