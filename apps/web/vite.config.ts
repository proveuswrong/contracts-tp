import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { SITE_NAME } from "./src/routes.ts";
import {
	RUNTIME_CONFIG_ENV,
	RUNTIME_CONFIG_PATH,
} from "./src/runtimeConfig.ts";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;

async function serveRuntimeConfig(
	request: IncomingMessage,
	response: ServerResponse,
	next: () => void,
): Promise<void> {
	if (request.url?.split("?")[0] !== RUNTIME_CONFIG_PATH) return next();
	const configPath = process.env[RUNTIME_CONFIG_ENV];
	response.setHeader("Cache-Control", "no-store");
	response.setHeader("Content-Type", "application/json");
	if (!configPath) {
		response.statusCode = HTTP_NOT_FOUND;
		response.end(JSON.stringify({ error: `${RUNTIME_CONFIG_ENV} is not set` }));
		return;
	}
	try {
		const body = await readFile(configPath, "utf8");
		response.statusCode = HTTP_OK;
		response.end(body);
	} catch {
		response.statusCode = HTTP_NOT_FOUND;
		response.end(JSON.stringify({ error: `cannot read ${configPath}` }));
	}
}

function runtimeConfig(): Plugin {
	return {
		name: "truth-post-runtime-config",
		configureServer(server) {
			server.middlewares.use(serveRuntimeConfig);
		},
		configurePreviewServer(server) {
			server.middlewares.use(serveRuntimeConfig);
		},
	};
}

function documentTitle(): Plugin {
	return {
		name: "truth-post-document-title",
		transformIndexHtml: () => [
			{ tag: "title", children: SITE_NAME, injectTo: "head" },
		],
	};
}

export default defineConfig({
	plugins: [react(), runtimeConfig(), documentTitle()],
});
