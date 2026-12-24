import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type JsonAgentSessionEvent, RpcClient } from "@earendil-works/pi-coding-agent";
import { describe, expect, vi } from "vite-plus/test";
import { untilState } from "../../../packages/harness/test/helpers.ts";
import { MODELS, PROVIDER } from "../../../packages/workflows/test/protocol.ts";
import { callText } from "./fixtures/fake-provider.ts";
import { onHost, PI_AGENTS, QUIET_MS, sleep, spawnedHandle } from "./pi-session.ts";

const PI = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));

const FAKE_PROVIDER = fileURLToPath(new URL("fixtures/fake-provider.ts", import.meta.url));

describe("pi with the package", () => {
	onHost(
		"brings the answer of a child back to the process",
		async ({ cwd }) => {
			// The environment of the test points the agent folder, the home, the config and the state at its temporary root.
			const pi = new RpcClient({
				cliPath: PI,
				cwd,
				provider: PROVIDER,
				model: MODELS[0],
				args: ["--no-session", "-e", PI_AGENTS, "-e", FAKE_PROVIDER],
			});

			const events: JsonAgentSessionEvent[] = [];

			const answers = () =>
				events.flatMap((event) =>
					event.type === "message_end" &&
					event.message.role === "custom" &&
					event.message.customType === "subagent-answer"
						? [event.message]
						: [],
				);

			await pi.start();

			try {
				pi.onEvent((event) => events.push(event));
				await pi.prompt(callText({ action: "spawn", name: "kid", prompts: ["Work"] }));

				await vi.waitFor(() => expect(JSON.stringify(answers()[0]?.content)).toContain("Answer to Task:\\nWork"), {
					timeout: 60_000,
					interval: 100,
				});
				await sleep(QUIET_MS);
				expect(answers()).toHaveLength(1);
			} finally {
				await pi.stop();
			}
		},
		180_000,
	);

	onHost(
		"brings the answer of a child into the run of the json mode that works",
		async ({ cwd, holdChild }) => {
			const releaseChild = holdChild("Task:\nWork");
			const releaseRun = holdChild("Late");
			const messages = [callText({ action: "spawn", name: "kid", prompts: ["Work"] }), "Hold Late"];
			const args = ["--mode", "json", "-p", "--no-session", "--provider", PROVIDER, "--model", MODELS[0]];

			const pi = spawn(PI, [...args, "-e", PI_AGENTS, "-e", FAKE_PROVIDER, ...messages], {
				cwd,
				stdio: ["ignore", "pipe", "inherit"],
			});

			const ended = once(pi, "exit");
			const events: JsonAgentSessionEvent[] = [];

			try {
				createInterface({ input: pi.stdout }).on("line", (line) => events.push(JSON.parse(line)));
				const ends = () => events.flatMap((event) => (event.type === "message_end" ? [event.message] : []));

				// The run of the second message works, and holds until `releaseRun`.
				await vi.waitFor(() => expect(JSON.stringify(ends())).toContain("Hold Late"), { timeout: 60_000 });
				releaseChild();
				const spawned = ends().flatMap((message) => (message.role === "toolResult" ? message.content : []));
				await untilState(
					spawnedHandle(spawned.map((part) => (part.type === "text" ? part.text : "")).join("")),
					"idle",
				);
				await sleep(QUIET_MS);
				releaseRun();
				await ended;

				const run = events.slice(events.findLastIndex((event) => event.type === "agent_start"));

				expect(events.filter((event) => event.type === "agent_start")).toHaveLength(2);
				expect(run).toContainEqual(
					expect.objectContaining({
						type: "message_end",
						message: expect.objectContaining({ role: "custom", customType: "subagent-answer" }),
					}),
				);
			} finally {
				pi.kill();
			}
		},
		180_000,
	);
});
