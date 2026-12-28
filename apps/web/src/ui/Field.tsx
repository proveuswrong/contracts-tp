import { type ReactNode, useId } from "react";
import { TONE_GLYPH } from "./Tone.ts";

export type FieldControlProps = {
	id: string;
	"aria-describedby"?: string;
	"aria-invalid"?: true;
};

type FieldProps = {
	label: string;
	hint?: ReactNode;
	error?: string;
	children: (control: FieldControlProps) => ReactNode;
};

export function Field({ label, hint, error, children }: FieldProps) {
	const id = useId();
	const hintId = `${id}-hint`;
	const errorId = `${id}-error`;
	const hasHint = hint !== undefined;
	const describedBy = [hasHint ? hintId : null, error ? errorId : null]
		.filter(Boolean)
		.join(" ");
	const control: FieldControlProps = { id };
	if (describedBy) control["aria-describedby"] = describedBy;
	if (error) control["aria-invalid"] = true;
	return (
		<div className="field">
			<label className="field__label" htmlFor={id}>
				{label}
			</label>
			{hasHint ? (
				<p className="field__hint" id={hintId}>
					{hint}
				</p>
			) : null}
			{children(control)}
			{error ? (
				<p className="field__error" id={errorId}>
					<span aria-hidden="true">{TONE_GLYPH.negative} </span>
					{error}
				</p>
			) : null}
		</div>
	);
}
