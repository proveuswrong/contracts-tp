import type { ReactNode } from "react";

export type TimelineStep = {
	key: string;
	label: string;
	state: "done" | "current" | "upcoming" | "skipped";
	when?: ReactNode;
	detail?: ReactNode;
};

const STATE_LABEL: Record<TimelineStep["state"], string> = {
	done: "Completed",
	current: "In progress",
	upcoming: "Not reached",
	skipped: "Did not happen",
};

export function Timeline({
	steps,
	label,
}: {
	steps: readonly TimelineStep[];
	label: string;
}) {
	return (
		<ol className="timeline" aria-label={label}>
			{steps.map((step) => (
				<li
					key={step.key}
					className={`timeline__step timeline__step--${step.state}`}
					aria-current={step.state === "current" ? "step" : undefined}
				>
					<span className="timeline__marker" aria-hidden="true" />
					<div className="timeline__content">
						<p className="timeline__label">
							{step.label}{" "}
							<span className="timeline__state">{STATE_LABEL[step.state]}</span>
						</p>
						{step.when === undefined ? null : (
							<p className="timeline__when">{step.when}</p>
						)}
						{step.detail === undefined ? null : (
							<div className="timeline__detail">{step.detail}</div>
						)}
					</div>
				</li>
			))}
		</ol>
	);
}
