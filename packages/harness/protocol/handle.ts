/**
 * The handles of the agents: the text that a request, a sender line and a person name one with. A child has a handle of
 * lowercase letters and digits, a Pi session `session:<caller>`, and another conversation of the host, such as an agent
 * of a workflow, `conversation:<id>`.
 */
type Handle =
	| { readonly kind: "child"; readonly handle: string }
	| { readonly kind: "session"; readonly caller: string }
	| { readonly kind: "conversation"; readonly id: string };

/** What `handle` names. */
export function parseHandle(handle: string): Handle {
	if (/^[a-z0-9]+$/.test(handle)) return { kind: "child", handle };
	const [, kind, id] = /^(session|conversation):(\S+)$/.exec(handle) ?? [];

	if (id === undefined) throw new Error(`Invalid subagent handle: ${handle}`);

	return kind === "session" ? { kind, caller: id } : { kind: "conversation", id };
}

/** The handle of the Pi session `caller`. */
export function sessionHandle(caller: string): string {
	return `session:${caller}`;
}

/** The handle of the conversation `id`. */
export function conversationHandle(id: string): string {
	return `conversation:${id}`;
}

/** How a text names an agent: `<name> (<handle>)`, or its handle alone. */
export function displayName(agent: { readonly handle: string; readonly name?: string | undefined }): string {
	return agent.name ? `${agent.name} (${agent.handle})` : agent.handle;
}
