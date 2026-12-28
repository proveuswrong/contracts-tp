import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "./Button.tsx";
import { type Tone, toneClass } from "./Tone.ts";

type Toast = { id: number; tone: Tone; message: string };
type ToastApi = { show: (tone: Tone, message: string) => void };

const ToastContext = createContext<ToastApi | null>(null);
const TOAST_LIFETIME_MS = 8000;

export function ToastProvider({ children }: { children: ReactNode }) {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const nextId = useRef(0);
	const timers = useRef(new Set<number>());

	useEffect(() => {
		const pending = timers.current;
		return () => {
			for (const timer of pending) window.clearTimeout(timer);
		};
	}, []);

	const dismiss = useCallback(
		(id: number) =>
			setToasts((current) => current.filter((toast) => toast.id !== id)),
		[],
	);

	const show = useCallback(
		(tone: Tone, message: string) => {
			const id = nextId.current++;
			setToasts((current) => [...current, { id, tone, message }]);
			const timer = window.setTimeout(() => {
				timers.current.delete(timer);
				dismiss(id);
			}, TOAST_LIFETIME_MS);
			timers.current.add(timer);
		},
		[dismiss],
	);

	const api = useMemo(() => ({ show }), [show]);
	return (
		<ToastContext.Provider value={api}>
			{children}
			<section className="toasts" aria-label="Notifications" aria-live="polite">
				{toasts.map((toast) => (
					<div key={toast.id} className={`toast ${toneClass(toast.tone)}`}>
						<p className="toast__message">{toast.message}</p>
						<Button
							variant="quiet"
							onClick={() => dismiss(toast.id)}
							aria-label="Dismiss notification"
						>
							×
						</Button>
					</div>
				))}
			</section>
		</ToastContext.Provider>
	);
}

export function useToast(): ToastApi {
	const api = useContext(ToastContext);
	if (!api) throw new Error("useToast must be used inside ToastProvider");
	return api;
}
