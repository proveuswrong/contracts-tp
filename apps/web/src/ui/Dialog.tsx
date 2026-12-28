import { type ReactNode, useEffect, useId, useRef } from "react";
import { Button } from "./Button.tsx";

type DialogProps = {
	open: boolean;
	title: string;
	onClose: () => void;
	children: ReactNode;
	footer?: ReactNode;
};

/** A modal dialog shown while `open` is true; Escape and the close button ask for `onClose`. */
export function Dialog({
	open,
	title,
	onClose,
	children,
	footer,
}: DialogProps) {
	const ref = useRef<HTMLDialogElement>(null);
	const titleId = useId();

	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		if (open && !dialog.open) dialog.showModal();
		if (!open && dialog.open) dialog.close();
	}, [open]);

	return (
		<dialog
			ref={ref}
			className="dialog"
			aria-labelledby={titleId}
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
		>
			<header className="dialog__header">
				<h2 id={titleId}>{title}</h2>
				<Button variant="quiet" onClick={onClose} aria-label="Close dialog">
					×
				</Button>
			</header>
			<div className="dialog__body">{children}</div>
			{footer === undefined ? null : (
				<footer className="dialog__footer">{footer}</footer>
			)}
		</dialog>
	);
}
