/**
 * The lists of todos in the store: one for each conversation, and one for each caller that is not a conversation of the
 * host, such as a Pi session.
 */
import type { Context } from "@earendil-works/chord/context";
import type { WatchHandle } from "@earendil-works/chord/watch";
import {
	type CommitChange,
	type ConversationId,
	defineDoc,
	defineDocFamily,
	type DocumentReader,
	type Session,
	type Tx,
} from "@earendil-works/pi-durable";
import { boundedReplay } from "../protocol/checkpoint.ts";
import { TODO_LIST_KIND, type Todo, type TodoList, type TodoState } from "../protocol/todo.ts";
import { watchCommits } from "./commit-watch.ts";

/** Whose list: a conversation, or a caller that is not a conversation of the host. */
export type TodoOwner =
	| { readonly kind: "conversation"; readonly id: ConversationId }
	| { readonly kind: "caller"; readonly caller: string };

/** The list of a conversation. */
export const ConversationTodos = defineDoc<TodoList>({
	kind: TODO_LIST_KIND,
	version: 1,
	scope: "conversation",
	history: "latest",
	checkpointWhen: boundedReplay,
	fork: "initial",
	initial: () => ({ todos: [] }),
});

/** The list of a caller that is not a conversation of the host, by caller. */
export const CallerTodos = defineDocFamily<TodoList, null>({
	kind: "harness.caller-todos",
	version: 1,
	scope: "session",
	checkpointWhen: boundedReplay,
	family: true,
	initial: () => ({ todos: [] }),
});

/** Adds a todo with the state `open` to the list of `owner` in `tx`, with the next ID of the list, and gives it. */
export async function addTodo(tx: Tx, owner: TodoOwner, text: string): Promise<Todo> {
	refuseEmpty(text);
	const list = await draftOf(tx, owner);
	const todo: Todo = { id: (list.todos.at(-1)?.id ?? 0) + 1, text, state: "open" };
	list.todos.push({ ...todo });

	return todo;
}

/**
 * Sets the state of the todo `change.id` of the list of `owner` in `tx`, and its text with `change.text`, and gives the
 * todo.
 */
export async function setTodo(
	tx: Tx,
	owner: TodoOwner,
	change: { readonly id: number; readonly state: TodoState; readonly text?: string | undefined },
): Promise<Todo> {
	if (change.text !== undefined) refuseEmpty(change.text);
	const list = await draftOf(tx, owner);
	const todo = list.todos.find((found) => found.id === change.id);

	if (todo === undefined) throw new Error(`Unknown todo: ${change.id}`);
	todo.state = change.state;

	if (change.text !== undefined) todo.text = change.text;

	// A draft cannot be used after its commit, so the todo is a copy.
	return { ...todo };
}

/** The list of `owner`. A list never changed is empty. */
export async function readTodos(
	reader: Pick<DocumentReader, "snapshot">,
	owner: TodoOwner,
	context: Context,
): Promise<TodoList> {
	const list = await (owner.kind === "conversation"
		? reader.snapshot(ConversationTodos, owner.id, context)
		: reader.snapshot(CallerTodos, owner.caller, context));

	return { todos: (list?.todos ?? []).map((todo) => ({ ...todo })) };
}

/**
 * A watch of the list of the conversation `id`, from the list now: its value is the list, or `null` while the
 * conversation has none. Each stored commit that changes the list gives a call, also the commit that creates it, which
 * a `watchDoc` of an absent document cannot give. Aborting `context` ends it, as does the close of `session`. A throw
 * of its listener ends it, and `closed` gives the error.
 */
export async function watchTodos(
	session: Pick<Session, "observeCommits" | "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<WatchHandle<Readonly<TodoList> | null>> {
	return watchCommits<Readonly<TodoList> | null>(
		session,
		async () => (await session.snapshot(ConversationTodos, id, context)) ?? null,
		(change) => listAfter(change, id),
		context,
	);
}

/** The list of the conversation `id` after `change`: `null` when it removed the list, nothing when it is not about it. */
function listAfter(change: CommitChange, id: ConversationId): Readonly<TodoList> | null | undefined {
	if (change.type !== "document" || change.record.kind !== TODO_LIST_KIND || change.conversationId !== id) {
		return undefined;
	}

	// SAFETY: only `ConversationTodos` has the kind `TODO_LIST_KIND`, and its value is a `TodoList`.
	return change.kind === "retire" ? null : (change.value as TodoList);
}

function refuseEmpty(text: string): void {
	if (text.trim() === "") throw new Error("The text of a todo is empty");
}

function draftOf(tx: Tx, owner: TodoOwner) {
	return owner.kind === "conversation" ? tx.doc(ConversationTodos, owner.id) : tx.doc(CallerTodos, owner.caller, null);
}
