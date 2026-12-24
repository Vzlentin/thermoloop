// A child of the session of a test, and what the session gets of it.
import { fileURLToPath } from "node:url";
import { vi } from "vite-plus/test";
import { send } from "../../../packages/harness/test/helpers.ts";
import { type PiSession, spawnedHandle } from "./pi-session.ts";

/** The prompt that the child gets for the task `Work`. */
export const TASK = "Task:\nWork";

/** The answer of the child. */
export const ANSWER = `Answer to ${TASK}`;

/** An extension that takes 1.5 s over each message of the user before the run starts. */
export const SLOW_INPUT = fileURLToPath(new URL("fixtures/slow-input.ts", import.meta.url));

/** Spawns a child with the task `Work` through the model of the session, and gives its handle. */
export async function spawnChild(pi: PiSession): Promise<string> {
	return spawnedHandle(await pi.call({ action: "spawn", name: "kid", prompts: ["Work"] }));
}

/** The message that the session of `pi` gets for the `Hello` of another agent. */
export const HELLO = "[from Pi session (session:other)]\nHello";

/** Sends `Hello` to the session of `pi` as another agent, once the host knows the session. */
export async function sendHello(pi: PiSession): Promise<void> {
	const line = {
		type: "send",
		requestId: "hello",
		caller: "other",
		handle: `session:${pi.session.sessionId}`,
		message: "Hello",
		followUp: false,
		notify: false,
	} as const;

	await vi.waitFor(() => send(line), { timeout: 30_000 });
}

/** The events of the timeline of `pi` from the answer on. */
export function fromAnswer(pi: PiSession): string[] {
	return pi.timeline.slice(pi.timeline.findIndex((event) => event.startsWith("custom:subagent-answer:")));
}
