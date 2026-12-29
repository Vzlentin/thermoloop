import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Question } from "../host.ts";
import type { AnyVerbName, Verbs } from "../verbs.ts";
import type { HostUnderTest } from "./conformance.ts";
import { type BareAnswer, type BareTurn, type FromHost, MODELS, PROVIDER, SWITCHES, type ToHost } from "./protocol.ts";

const PROCESS = fileURLToPath(new URL("bare-process.ts", import.meta.url));

/** pi-durable alone, in a process of its own, so `restart` is a real kill. */
export interface BareHost extends Omit<HostUnderTest, "turns" | "person"> {
	turns(answer: (turn: BareTurn) => BareAnswer | Promise<BareAnswer>): void;
	person: HostUnderTest["person"] & {
		clean(input: Parameters<Verbs["clean"]>[0]): ReturnType<Verbs["clean"]>;
	};
	/** The questions that the host showed. */
	readonly questions: readonly Question[];
	/** The questions that it took back. */
	readonly hidden: readonly Question[];
	/** Cuts the link to `MACHINE`: each call of its environment fails, as over a connection that is lost. */
	cutLink(): Promise<void>;
	restoreLink(): Promise<void>;
	/** Makes each command end with an unknown error, on a machine that answers. */
	breakCommands(): Promise<void>;
	/** Makes the machine one that the agents may not use. */
	forbidMachine(): Promise<void>;
	/** Makes the agent tool refuse each new turn, because the machine does not take its folder. */
	refuseTurns(): Promise<void>;
	/** How many turns it refused. */
	refusals(): Promise<number>;
	/** Restarts the process with a clock that is `ms` milliseconds ahead. */
	restartAhead(ms: number): Promise<void>;
	/** Kills the process and leaves it dead. */
	kill(): Promise<void>;
	close(): Promise<void>;
}

type Pending = { resolve(value: never): void; reject(error: Error): void };

/** `env` is added to the environment of the process. */
export async function openBareHost(env: Readonly<Record<string, string>> = {}): Promise<BareHost> {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "bare-host-")));
	const cwd = join(folder, "work");
	const configDir = join(folder, "config");
	const pending = new Map<number, Pending>();
	const questions: Question[] = [];
	const hidden: Question[] = [];
	let answer: (turn: BareTurn) => BareAnswer | Promise<BareAnswer> = () => ({ fail: "the test expects no turn" });
	let calls = 0;

	await mkdir(cwd);
	await mkdir(configDir);

	const open = async (): Promise<ChildProcess> => {
		const child = fork(PROCESS, [folder], {
			execArgv: [],
			env: { ...process.env, ...env },
			stdio: ["ignore", "inherit", "inherit", "ipc"],
		});

		const ready = Promise.withResolvers<void>();

		child.on("message", async (message: FromHost) => {
			switch (message.kind) {
				case "ready":
					ready.resolve();
					break;
				case "turn": {
					const given = await answer(message.turn);

					// A kill can come before the answer.
					if (child.connected) child.send({ kind: "answer", id: message.id, answer: given } satisfies ToHost);
					break;
				}

				case "shown":
					questions.push(message.question);
					break;
				case "hidden":
					hidden.push(message.question);
					break;
				case "done":
					// SAFETY: the process answers a call with the output of its verb.
					pending.get(message.id)?.resolve(message.value as never);
					pending.delete(message.id);
					break;
				case "failed":
					pending.get(message.id)?.reject(new Error(message.error));
					pending.delete(message.id);
			}
		});
		child.on("exit", (code, signal) => {
			const error = new Error(`the host ended with ${code ?? signal}`);

			ready.reject(error);

			for (const { reject } of pending.values()) reject(error);
			pending.clear();
		});
		await ready.promise;

		return child;
	};

	let host = await open();

	const kill = async () => {
		if (host.exitCode !== null || host.signalCode !== null) return;
		const exit = once(host, "exit");

		host.kill("SIGKILL");
		await exit;
	};

	const call = <T>(verb: AnyVerbName | "idle", input: unknown): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const id = ++calls;

			pending.set(id, { resolve, reject });
			// SAFETY: each method below gives the input of its verb.
			host.send((verb === "idle" ? { kind: verb, id } : { kind: "call", id, verb, input }) as ToHost);
		});

	const restart = async () => {
		await kill();
		host = await open();
	};

	return {
		cwd,
		configDir,
		defaultModel: `${PROVIDER}/${MODELS[0]}`,
		otherModel: `${PROVIDER}/${MODELS[1]}`,
		questions,
		hidden,
		turns(next) {
			answer = next;
		},
		start: (request) => call("start", request),
		list: () => call("list", {}),
		show: (key, wait) => call("show", wait === undefined ? { key } : { key, wait }),
		answer: (key, question, text) => call("answer", { key, question, text }),
		stop: (key) => call("stop", { key }),
		person: {
			asked: (input) => call("asked", input),
			change: (input) => call("change", input),
			patch: (input) => call("patch", input),
			clean: (input) => call("clean", input),
		},
		idle: () => call("idle", {}),
		cutLink: () => writeFile(join(folder, SWITCHES.away), ""),
		restoreLink: () => rm(join(folder, SWITCHES.away)),
		breakCommands: () => writeFile(join(folder, SWITCHES.broken), ""),
		forbidMachine: () => writeFile(join(folder, SWITCHES.forbidden), ""),
		refuseTurns: () => writeFile(join(folder, SWITCHES.refused), ""),
		refusals: async () => (await readFile(join(folder, "refusals"), "utf8")).split("\n").length - 1,
		async restartAhead(ms) {
			await writeFile(join(folder, SWITCHES.ahead), String(ms));
			await restart();
		},
		kill,
		restart,
		async close() {
			await kill();
			await rm(folder, { recursive: true, force: true });
		},
	};
}
