import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { renderStoredTheme } from "./shell/theme.ts";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/components.css";
import "./styles/reading.css";

renderStoredTheme();

const root = document.body.appendChild(document.createElement("div"));
createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
