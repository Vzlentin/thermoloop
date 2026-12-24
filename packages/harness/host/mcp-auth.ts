/**
 * The credentials of the MCP servers, kept as Pi keeps them so that Pi and the host share one sign-in: the OAuth state
 * of each server in `mcp-auth.json` of Pi's agent directory under Pi's file lock, and Pi's refresh lock for each
 * server. The host never signs in: a server that needs it gets Pi's sign-in message.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Models } from "@earendil-works/pi-ai/models";
import { type McpOAuthConfig, mcpNamespace } from "@earendil-works/pi-mcp";
import {
	createMcpAuthProvider,
	type McpAuthProvider,
	type McpOAuthServerStore,
	type McpOAuthSettings,
	type McpOAuthState,
	McpRefreshLockBusyError,
} from "@earendil-works/pi-mcp/oauth";
import lockfile from "proper-lockfile";
import { hasCode, readJsonFile, updateJsonFile } from "../protocol/json-file.ts";
import { isClientMetadataDocumentCallback, type McpServerEntry } from "./mcp-config.ts";

/** A refresh lock that its holder stopped renewing (the process was killed) is taken over after this. */
const REFRESH_LOCK_STALE_MS = 20_000;

/** How long to wait for the refresh of another process: longer than a stale lock lives. */
const REFRESH_LOCK_WAIT_MS = 25_000;
const REFRESH_LOCK_RETRY_MS = 100;

/** Pi's client identity for refreshes, so a refresh uses the client that Pi signed in with. */
const PI_CLIENT = {
	clientName: "pi",
	clientMetadataDocuments: { baseUrl: "https://pi.dev/oauth", listsRedirectUrl: isClientMetadataDocumentCallback },
};

/** The auth of the server `entry`: its OAuth tokens, the token of its `/login` provider, or none. */
export function mcpAuth(entry: McpServerEntry, agentDir: string, models: Models): McpAuthProvider | undefined {
	const { config } = entry;

	if (!("url" in config)) return undefined;
	const provider = entry.authProvider;

	if (provider !== undefined) {
		// Read at each request, so the refreshes of the provider apply.
		const token = async () => (await models.getAuth(provider).catch(() => undefined))?.auth.apiKey;

		return { token, settled: async () => undefined };
	}

	if (Object.keys(config.headers ?? {}).some((header) => header.toLowerCase() === "authorization")) return undefined;

	return createMcpAuthProvider({
		...PI_CLIENT,
		serverUrl: config.url,
		store: serverStore(agentDir, entry.name, config.url),
		settings: () => oauthSettings(config.oauth ?? {}),
		// The host never signs in: a challenge only fails the connect.
		onChallenge: () => undefined,
	});
}

function oauthSettings({ authServerMetadataUrl, ...oauth }: McpOAuthConfig): McpOAuthSettings {
	// SAFETY: the fields come from JSON, which has no `undefined`.
	const settings = oauth as McpOAuthSettings;

	return authServerMetadataUrl === undefined
		? settings
		: { ...settings, authServerMetadataUrl: new URL(authServerMetadataUrl) };
}

/** The state of the server `name` at `serverUrl` in `agentDir/mcp-auth.json`, under the key that Pi gives it. */
function serverStore(agentDir: string, name: string, serverUrl: string): McpOAuthServerStore {
	const path = join(agentDir, "mcp-auth.json");
	const key = `${mcpNamespace(name)}|${new URL(serverUrl).href}`;
	// SAFETY: as in Pi, a state is kept as it is; pi-mcp checks its URL before it uses it.
	const read = () => (readJsonFile(path) ?? {}) as Record<string, McpOAuthState>;

	return {
		load: () => read()[key],
		save: (state) => void updateJsonFile(path, read, (states) => ({ ...states, [key]: state })),
		withRefreshLock: (fn) => withRefreshLock(agentDir, key, fn),
	};
}

/**
 * Runs `fn` while no other process refreshes the tokens of `key`, with Pi's lock file for it. Throws
 * `McpRefreshLockBusyError` when another process holds the lock for the whole wait.
 */
async function withRefreshLock<T>(agentDir: string, key: string, fn: () => Promise<T>): Promise<T> {
	mkdirSync(agentDir, { recursive: true, mode: 0o700 });
	const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);

	const release = await lockfile
		.lock(join(agentDir, `mcp-auth-refresh-${hash}`), {
			realpath: false,
			stale: REFRESH_LOCK_STALE_MS,
			retries: {
				retries: REFRESH_LOCK_WAIT_MS / REFRESH_LOCK_RETRY_MS,
				factor: 1,
				minTimeout: REFRESH_LOCK_RETRY_MS,
				maxTimeout: REFRESH_LOCK_RETRY_MS,
			},
			// The default throws from a timer. A lost lock at worst lets two refreshes overlap.
			onCompromised: () => undefined,
		})
		.catch((cause: unknown) => {
			throw hasCode(cause, "ELOCKED") ? new McpRefreshLockBusyError() : cause;
		});

	try {
		return await fn();
	} finally {
		await release().catch(() => undefined);
	}
}
