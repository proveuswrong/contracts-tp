import type { ButtonHTMLAttributes } from "react";
import { classes } from "./classes.ts";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: "primary" | "secondary" | "quiet";
};

export function Button({
	variant = "secondary",
	className,
	type = "button",
	...rest
}: ButtonProps) {
	return (
		<button
			type={type}
			className={classes("button", `button--${variant}`, className)}
			{...rest}
		/>
	);
}
