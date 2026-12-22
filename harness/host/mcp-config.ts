/**
 * The MCP servers of the host, read as Pi's MCP extension reads them: `mcp.json` in Pi's agent directory and, when the
 * project is trusted, `.pi/mcp.json` of the project directory, whose entries replace or override the global ones.
 */
import { join } from "node:path";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import {
	isMcpServerOverride,
	type McpServerConfig,
	mcpNamespace,
	validateMcpServerConfig,
} from "@earendil-works/pi-mcp";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { readJsonFile } from "../protocol/json-file.ts";
import { errorMessage } from "../protocol/requests.ts";

const JsonObject = Type.Record(Type.String(), Type.Unknown());

type JsonObject = Static<typeof JsonObject>;

const ConfigFile = Type.Object({ mcpServers: Type.Optional(JsonObject) });

/** The fields that Pi adds to the `mcpServers` shape of pi-mcp. */
const PiFields = Type.Object({
	exposure: Type.Optional(Type.String()),
	toolExposure: Type.Optional(Type.Record(Type.String(), Type.String())),
	auth: Type.Optional(Type.Object({ provider: Type.String({ minLength: 1 }) })),
});

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** A value that Pi resolves as `${VAR}`, `$VAR` or `!command`, which the host does not. */
const RESOLVED_VALUE = /^!|\$/;

/** One enabled server, checked. */
export type McpServerEntry = {
	readonly name: string;
	readonly config: McpServerConfig;
	/**
	 * How scripts reach its tools: `direct` ones are in the prompt, `hidden` ones are not there, and a script finds the
	 * others.
	 */
	readonly exposure: string;
	/** The exposure of single tools, by name or by pattern with `*`. */
	readonly toolExposure: Readonly<Record<string, string>>;
	/** The provider whose `/login` token the server gets, for an HTTP server with `auth`. */
	readonly authProvider: string | undefined;
};

/** The servers of the host, and the problems of the files, one line each. */
type McpConfig = { readonly servers: readonly McpServerEntry[]; readonly errors: readonly string[] };

/** The servers of `agentDir/mcp.json` and, when `trusted`, of `cwd/.pi/mcp.json`; disabled servers are left out. */
export function loadMcpConfig(agentDir: string, cwd: string, trusted: boolean): McpConfig {
	const errors: string[] = [];
	const servers = new Map<string, JsonObject>();
	const entries = new Map<string, McpServerEntry>();
	const paths = [join(agentDir, "mcp.json"), ...(trusted ? [join(cwd, CONFIG_DIR_NAME, "mcp.json")] : [])];

	for (const [index, path] of paths.entries()) {
		for (const [name, value] of Object.entries(readServers(path, errors))) {
			try {
				if (!Value.Check(JsonObject, value)) throw new Error(`server "${name}" must be an object`);
				const base = servers.get(name);
				const raw = index === 1 && isMcpServerOverride(value) && base !== undefined ? overridden(base, value) : value;
				const entry = checkEntry(name, raw);

				// Names that differ only in `-` and `_` would share a namespace.
				const clash = [...servers.keys()].find((other) => other !== name && mcpNamespace(other) === mcpNamespace(name));

				if (clash !== undefined) throw new Error(`server "${name}" conflicts with "${clash}"`);

				// A repository must not pick where a credential goes.
				if (index === 1 && raw === value && entry.authProvider !== undefined) {
					throw new Error(`server "${name}": auth is only allowed in the global mcp.json`);
				}

				servers.set(name, raw);
				entries.set(name, entry);
			} catch (error) {
				errors.push(`${path}: ${errorMessage(error)}`);
			}
		}
	}

	return { servers: [...entries.values()].filter(({ config }) => config.enabled !== false), errors };
}

/** The `mcpServers` of the file `path`: none without a file, and with a file that is not valid. */
function readServers(path: string, errors: string[]): JsonObject {
	try {
		const file = readJsonFile(path);

		if (Value.Check(ConfigFile, file)) return file.mcpServers ?? {};
		errors.push(`${path}: expected an object with an "mcpServers" object`);
	} catch (error) {
		errors.push(`${path}: ${errorMessage(error)}`);
	}

	return {};
}

/** The global server `base` with the fields that a project may set over it. */
function overridden(base: JsonObject, { enabled, exposure, toolExposure }: JsonObject): JsonObject {
	const set = Object.entries({ enabled, exposure, toolExposure }).filter(([, value]) => value !== undefined);

	return { ...base, ...Object.fromEntries(set) };
}

/** The exposure of the tool `tool` of `entry`: its `toolExposure`, exact or with `*`, else that of the server. */
export function toolExposure(entry: McpServerEntry, tool: string): string {
	const matching = Object.entries(entry.toolExposure).find(
		([pattern]) => pattern.includes("*") && toolPattern(pattern).test(tool),
	);

	return entry.toolExposure[tool] ?? matching?.[1] ?? entry.exposure;
}

/** The entry of the server `name`. It throws what is wrong with it. */
function checkEntry(name: string, raw: JsonObject): McpServerEntry {
	const result = validateMcpServerConfig(name, raw, {
		checkMetadataDocumentCallback: (callbackUrl) =>
			isClientMetadataDocumentCallback(callbackUrl)
				? undefined
				: 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback',
	});

	if (result.kind === "invalid") throw new Error(result.error);
	const { config } = result;

	if (!Value.Check(PiFields, config)) throw new Error(`server "${name}": exposure, toolExposure or auth is not valid`);
	const url = result.kind === "http" ? new URL(result.config.url) : undefined;
	const auth = url === undefined ? undefined : config.auth;

	if (auth !== undefined && url?.protocol !== "https:" && !LOOPBACK_HOSTS.includes(url?.hostname ?? "")) {
		throw new Error(`server "${name}": auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]`);
	}

	const secrets =
		result.kind === "http"
			? { ...result.config.headers, "oauth.clientSecret": result.config.oauth?.clientSecret }
			: { ...result.config.env };

	const [field] = Object.entries(secrets).find(([, value]) => RESOLVED_VALUE.test(value ?? "")) ?? [];

	if (field !== undefined) {
		throw new Error(
			`server "${name}": "${field}" uses \${VAR}, $VAR or !command, which the harness host does not resolve`,
		);
	}

	const { exposure = "codemode", toolExposure = {} } = config;

	return { name, config, exposure, toolExposure, authProvider: auth?.provider };
}

/**
 * Whether Pi's Client ID Metadata Documents list the loopback `callbackUrl`: `/callback` on localhost and 127.0.0.1, on
 * any port. Without `callbackUrl`, Pi uses such a URI.
 */
export function isClientMetadataDocumentCallback(callbackUrl: string | undefined): boolean {
	if (callbackUrl === undefined) return true;
	const url = new URL(callbackUrl);

	return url.hostname !== "[::1]" && url.pathname === "/callback";
}

/** A tool name pattern where `*` matches any characters. */
function toolPattern(pattern: string): RegExp {
	return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`);
}
