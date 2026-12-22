import { type Static, type TProperties, Type } from "typebox";

/**
 * The target of `watch`, `input`, `abort`, `stop`, `query` and `todo`: a child by handle, or a conversation that the
 * children library opened, such as a child of a task.
 */
export type Target =
	| { readonly kind: "child"; readonly handle: string }
	| { readonly kind: "conversation"; readonly id: string };

/** The prefix of the handle of a Pi session, `session:<caller>`. */
const SESSION_PREFIX = "session:";

/** The prefix of the handle of a conversation of the children library, `conversation:<id>`. */
const CONVERSATION_PREFIX = "conversation:";

/** The handle of the Pi session `caller`. */
export function sessionHandle(caller: string): string {
	return `${SESSION_PREFIX}${caller}`;
}

/** The handle of the conversation `id` of the children library. */
export function conversationHandle(id: string): string {
	return `${CONVERSATION_PREFIX}${id}`;
}

/**
 * The target of a handle, as `send` takes it and a sender line names it: a target, or a Pi session by the caller of
 * its `answers` request.
 */
type HandleTarget = Target | { readonly kind: "session"; readonly caller: string };

/**
 * The target of `handle`: a child by its handle of lowercase letters and digits, `session:<caller>` or
 * `conversation:<id>`. Nothing for another text.
 */
export function parseHandle(handle: string): HandleTarget | undefined {
	if (/^[a-z0-9]+$/.test(handle)) return { kind: "child", handle };
	const session = afterPrefix(handle, SESSION_PREFIX);

	if (session !== undefined) return { kind: "session", caller: session };
	const conversation = afterPrefix(handle, CONVERSATION_PREFIX);

	return conversation === undefined ? undefined : { kind: "conversation", id: conversation };
}

/** The text of `handle` after `prefix`, when it has one and it has no white space. */
function afterPrefix(handle: string, prefix: string): string | undefined {
	const rest = handle.startsWith(prefix) ? handle.slice(prefix.length) : "";

	return /^\S+$/.test(rest) ? rest : undefined;
}

/**
 * The two objects with `fields` and a target on the wire: one with `handle`, one with `conversation`. Each refuses the
 * other key, because an object schema accepts extra keys. A caller that needs one schema wraps them in a union.
 */
export function withTarget<F extends TProperties>(fields: F) {
	const handle = Type.Object({ ...fields, handle: Type.String(), conversation: Type.Optional(Type.Never()) });
	const conversation = Type.Object({ ...fields, conversation: Type.String(), handle: Type.Optional(Type.Never()) });
	const branches: [typeof handle, typeof conversation] = [handle, conversation];

	return branches;
}

/**
 * The three objects with `fields` and the target of a list on the wire: the two of `withTarget`, and one with no
 * target. A line that matches no branch gets the error of the branch with the fewest errors, the first one on a tie, so
 * this order sets the error text.
 */
export function withListTarget<F extends TProperties>(fields: F) {
	const absent = Type.Optional(Type.Never());
	const none = Type.Object({ ...fields, handle: absent, conversation: absent });
	const branches: [...ReturnType<typeof withTarget<F>>, typeof none] = [...withTarget(fields), none];

	return branches;
}

/** A target on the wire: a handle, or a conversation ID. */
export const TargetRef = Type.Union(withTarget({}));

export type TargetRef = Static<typeof TargetRef>;

/** The target of a list on the wire: a target, or none (`{}`) for the list of the caller. */
export const ListTarget = Type.Union(withListTarget({}));

export type ListTarget = Static<typeof ListTarget>;

/** The target of a wire reference. */
export function parseTarget(ref: TargetRef): Target {
	return ref.conversation !== undefined
		? { kind: "conversation", id: ref.conversation }
		: { kind: "child", handle: ref.handle };
}

/** The wire reference of `target`. */
export function targetRef(target: Target): TargetRef {
	return target.kind === "child" ? { handle: target.handle } : { conversation: target.id };
}
