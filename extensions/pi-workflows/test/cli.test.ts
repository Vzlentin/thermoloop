import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { type BareHost, openBareHost } from "../../../packages/workflows/test/bare-host.ts";
import { until, write } from "../../../packages/workflows/test/support.ts";
import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import type { Door } from "../cli/door.ts";
import { main } from "../cli/main.ts";
import type { Shell } from "../cli/shell.ts";

const KIT = fileURLToPath(new URL("../../../packages/kit", import.meta.url));

const SCRIPTS = {
	echo: `// The arguments, as the script gets them.
export const meta = {
	description: "Gives its arguments.",
	args: {
		item: { type: "text", positional: true, required: true, label: "work item" },
		note: { type: "text" },
		rounds: { type: "number", default: 3 },
		mode: { type: "string" },
		deep: { type: "boolean" },
	},
};
return args;`,
	strict: `export const meta = { args: { to: { type: "string", positional: true, required: true } } };
return args;`,
	optional: `export const meta = { args: { item: { type: "text" } } };
return args.item ?? "nothing";`,
	placed: `export const meta = { repo: true };
return 1;`,
	coded: `export const meta = { args: { status: { type: "string", positional: true } }, exit: { fine: 0, bad: 7 } };
return { status: args.status, report: ["one", "two"] };`,
	fails: `title("My run"); await sh("echo why >&2; exit 4");`,
	asks: `phase("first"); log("before"); const a = await input("Which?"); phase("second"); log("after"); return "took " + a;`,
	slow: `phase("sleeping"); await sleep(3600000);`,
	staged: `phase("plan", ["build", "review", "judge"]); phase("build"); await sleep(3600000);`,
	outer: `phase("work"); log("hello"); await sh("true"); await run("inner"); return { status: "shipped" };`,
	inner: `await sh("echo no >&2; false", { settle: true }); return 1;`,
	clash: `export const meta = { args: { json: { type: "boolean" } } };`,
	judged: `return agent("judge it", { as: "judge" });`,
	staffed: `return parallel([() => agent("build it", { as: "implementer" }), () => agent("review it", { as: "reviewer" })]);`,
};

let host: BareHost;

/** The handle and the title of each attach of the command, in order. */
const attaches: { readonly handle: string; readonly title: string }[] = [];

beforeAll(async () => {
	host = await openBareHost();
	await Promise.all(
		Object.entries(SCRIPTS).map(([name, text]) => write(join(host.cwd, `.workflows/scripts/${name}.js`), text)),
	);
});

afterAll(() => host.close());

function doorOf({ start, list, show, answer, stop, person }: BareHost): Door {
	const verbs = {
		start,
		list: () => list(),
		show: ({ key, wait }: { key: string; wait?: number }) => show(key, wait),
		answer: ({ key, question, text }: { key: string; question: number; text: string }) => answer(key, question, text),
		stop: ({ key }: { key: string }) => stop(key),
		...person,
	};

	return {
		// SAFETY: each verb gets its own input and gives its own output.
		call: (verb, input) => verbs[verb](input as never) as never,
	};
}

/** The state folder of version 0.9, which a test makes. */
let earlierState = "/none";

type Given = { readonly stdin?: string; readonly interrupt?: AbortSignal; readonly onLine?: (line: string) => void };

async function cli(args: readonly string[], { stdin, interrupt, onLine }: Given = {}) {
	const out: string[] = [];
	const err: string[] = [];

	const shell: Shell = {
		door: doorOf(host),
		cwd: host.cwd,
		kitDir: KIT,
		configDir: host.configDir,
		version: async () => "1.2.3",
		earlierState,
		stdin: async () => stdin,
		stdout: (line) => {
			out.push(line);
			onLine?.(line);
		},
		stderr: (line) => {
			err.push(line);
			onLine?.(line);
		},
		interrupt: interrupt ?? new AbortController().signal,
		attach: async (handle, title) => void attaches.push({ handle, title }),
	};

	const code = await main(args, shell);

	return { code, out, err };
}

/** Starts a run in the background and gives its key. */
async function detached(...args: string[]): Promise<string> {
	const { code, out } = await cli([...args, "--detach"]);
	const key = /^run (\S+)$/.exec(out[0] ?? "")?.[1];

	expect([code, out.length]).toEqual([0, 1]);

	if (key === undefined) throw new Error(`no key in ${out[0]}`);

	return key;
}

async function asking(): Promise<string> {
	const key = await detached("asks");

	await until(host, key, ({ run }) => run.state === "waiting");

	return key;
}

/** The arguments that the script `echo` gets. */
async function echoed(args: readonly string[], stdin?: string): Promise<unknown> {
	const { code, out } = await cli(["echo", ...args], stdin === undefined ? {} : { stdin });

	expect(code).toBe(0);

	return JSON.parse(out[1] ?? "");
}

describe("the arguments of a workflow", () => {
	it("gives the script its flags and its positional text, with the defaults", async () => {
		expect(await echoed(["Fix it", "--rounds", "5", "--mode=fast", "--deep"])).toEqual({
			item: "Fix it",
			rounds: 5,
			mode: "fast",
			deep: true,
		});
		expect(await echoed(["--item", "Fix it"])).toEqual({ item: "Fix it", rounds: 3, deep: false });
		expect(await echoed(["--", "--deep"])).toMatchObject({ item: "--deep", deep: false });
	});

	it("reads a text from a .md file or from stdin, for the required text first", async () => {
		await write(join(host.cwd, "plan.md"), "# The plan\nmore\n");
		expect(await echoed(["plan.md"], " \n")).toMatchObject({ item: "# The plan\nmore\n" });
		const piped = await echoed([], "from stdin\n");

		expect(piped).toMatchObject({ item: "from stdin\n" });
		expect(piped).not.toHaveProperty("note");
		expect((await cli(["optional"], { stdin: "" })).out[1]).toBe("nothing");
		expect((await cli(["optional"], { stdin: "text" })).out[1]).toBe("text");
	});

	it.each([
		[["nothing"], "no command or workflow nothing"],
		[["echo"], "missing work item"],
		[["echo", "a", "b"], "give the work item as one argument"],
		[["echo", "a", "--item", "b"], "give the work item once"],
		[["echo", "a", "--rounds", "0"], "--rounds must be a positive integer"],
		[["echo", "a", "--rounds", "two"], "--rounds must be a positive integer"],
		[["echo", "a", "--mode"], "argument missing"],
		[["echo", "a", "--other"], "Unknown option '--other'"],
		[["echo", "a", "--repo", "b"], "Unknown option '--repo'"],
		[["strict"], "missing to"],
		[["fails", "word"], "unexpected argument word"],
		[["list", "word"], "unexpected argument word"],
		[["show"], "missing <key>"],
		[["log", "key", "--json"], "Unknown option '--json'"],
		[["answer", "key"], "missing <text>"],
		[["answer", "key", " "], "the answer needs a text that is not blank"],
		[["resume", "key", "--answer", " "], "the answer needs a text that is not blank"],
		[["rpi", "a"], "rpi is not in this version: use ship"],
		[["fix", "a"], "fix is not in this version: use thermoloop"],
		[["save", "key", "name"], "save is not in this version: copy the script to .workflows/scripts/NAME.js"],
		[["check", "echo"], "check is not in this version: use `workflows NAME --help`"],
		[["sweep"], "missing <key>"],
		[["echo", "a", "--agents", "judge"], "--agents 'judge' must be <name>=<provider>/<id>:<thinking>"],
		[["echo", "a", "--agents", "=fake/other"], "--agents '=fake/other' must be <name>=<provider>/<id>:<thinking>"],
		[["echo", "a", "--agents", "judge=:"], "--agents 'judge=:' must be <name>=<provider>/<id>:<thinking>"],
		[
			["echo", "a", "--agents", "judge=other:high"],
			"--agents 'judge=other:high' has a model that is not <provider>/<id>",
		],
		[["echo", "a", "--agents", "judge=:low,judge=fake/other"], "--agents 'judge=fake/other' gives judge again"],
	])("exits 2 with the usage for %j, and starts nothing", async (args, message) => {
		const before = (await host.list()).length;
		const { code, out, err } = await cli(args);

		expect([code, out]).toEqual([2, []]);
		expect(err[0]).toContain(message);
		expect(err.at(-1)).toMatch(/^Run "workflows .*--help" for more\.$/);
		expect((await host.list()).length).toBe(before);
	});

	it("gives the agents of the run the model and thinking of --agents", async () => {
		const models: (string | undefined)[] = [];

		host.turns(({ model }) => {
			models.push(model);

			return { text: "judged" };
		});
		const { code, out } = await cli(["judged", "--agents", ` *=${host.otherModel}:high `]);

		expect([code, out[1], models]).toEqual([0, "judged", [host.otherModel]]);
	});

	it("exits 1 for what the host refuses, and for a script that takes a flag of the command", async () => {
		const unread = await cli(["echo", "no.md"]);

		expect([unread.code, unread.out, unread.err.length]).toEqual([1, [], 1]);
		expect(unread.err[0]).toContain(`cannot read ${join(host.cwd, "no.md")}`);
		expect((await cli(["placed", "--repo", "none"])).err[0]).toContain("none is not the top level");
		expect((await cli(["clash"])).err).toEqual(["workflows: clash: meta.args.json is a flag of the command"]);
	});

	it.each([[["show"]], [["log"]], [["wait"]], [["answer", "yes"]], [["stop"]], [["attach"]]])(
		"exits 4 for %j of an unknown run",
		async ([command = "", ...rest]) => {
			const { code, out, err } = await cli([command, "none", ...rest]);

			expect([code, out]).toEqual([4, []]);
			expect(err[0]).toContain("no run none");
		},
	);

	it.each([[[]], [["--help"]], [["-h"]], [["help"]]])("lists what a person can start and do for %j", async (args) => {
		const { code, out, err } = await cli(args);
		const row = (name: string) => out.find((line) => new RegExp(`^  ${name} `).test(line));

		expect([code, err]).toEqual([0, []]);
		expect(row("echo")).toContain("Gives its arguments");
		expect(row("judge"), "without its parentheses").not.toContain("(");
		expect(row("implement"), "a part of others").toBeUndefined();

		for (const name of ["list", "show", "answer", "diff", "clean"]) expect(row(name)).toBeDefined();
		expect(Math.max(...out.map((line) => line.length))).toBeLessThanOrEqual(100);
	});

	it("still lists the others when one script is wrong", async () => {
		const file = join(host.cwd, ".workflows/scripts/wrong.js");

		await write(file, "export const meta = 5;");

		try {
			const { code, out } = await cli(["--help"]);

			expect(code).toBe(0);
			expect(out.find((line) => line.startsWith("  wrong "))).toContain("cannot run");
			expect(out.some((line) => line.startsWith("  echo "))).toBe(true);
		} finally {
			await rm(file);
		}
	});

	it("gives the arguments of a workflow from its meta, and starts nothing", async () => {
		const before = (await host.list()).length;
		const { code, out } = await cli(["echo", "--help"]);
		const text = out.join("\n");

		expect(code).toBe(0);
		expect(out[0]).toBe("Gives its arguments.");
		expect(text).toContain("workflows echo WORK-ITEM [flags]");
		expect(text).toMatch(/--rounds N .*default 3/);
		expect(text).toMatch(/--note TEXT\|FILE\.md .*stdin, optional/);
		expect(text).not.toContain("--repo");
		expect(await cli(["help", "echo"])).toEqual(await cli(["echo", "--help"]));
		expect((await cli(["show", "--help"])).out.join("\n")).toContain("workflows show KEY");
		expect((await host.list()).length).toBe(before);
	});

	it.each([
		["placed", false],
		["judge", false],
		["land", false],
		["thermoloop", false],
		["ship", true],
		["campaign", true],
	])("offers a repository on GitHub in the help of %s: %s", async (workflow, clones) => {
		const text = (await cli([workflow, "--help"])).out.join("\n");

		expect(text).toMatch(clones ? /--repo REPO .*owner\/name on GitHub/ : /--repo REPO .*local repository/);
		expect(text.includes("GitHub (default")).toBe(clones);
	});
});

describe("the end of a run", () => {
	it.each([
		["fine", 0],
		["bad", 7],
		["other", 1],
	])("exits by the status %s, and prints the report", async (status, code) => {
		const ended = await cli(["coded", status]);

		expect(ended).toMatchObject({ code, err: [] });
		expect(ended.out.slice(1)).toEqual(["one", "two"]);
	});

	it("exits 1 for a run that failed or was stopped", async () => {
		const failed = await cli(["fails"]);

		expect([failed.code, failed.out.length]).toEqual([1, 1]);
		expect(failed.err.join("\n")).toMatch(/^failed My run: .*exited with 4.*\nwhy/);
		const key = await detached("slow");

		await until(host, key, ({ steps }) => steps.length > 0);
		expect(await cli(["stop", key])).toEqual({ code: 0, out: ["stopped slow"], err: [] });
		expect(await cli(["wait", key])).toEqual({ code: 1, out: [], err: ["sleeping", "stopped slow"] });
	});

	it("refuses to stop a run that ended", async () => {
		const key = await detached("optional");

		await cli(["wait", key]);
		expect(await cli(["stop", key])).toMatchObject({ code: 1, err: [`workflows: run ${key} has already completed`] });
	});
});

describe("a question", () => {
	it("ends the command with 3, and the run goes on with its answer", async () => {
		const asked = await cli(["asks"]);
		const key = asked.out[0]?.slice("run ".length) ?? "";

		expect(asked).toEqual({
			code: 3,
			out: [`run ${key}`, "Which?"],
			err: ["first", "  before", `answer with: workflows answer ${key} <text>`],
		});
		expect(await cli(["answer", key, "this one"])).toEqual({ code: 0, out: [`answered run ${key}`], err: [] });
		expect(await cli(["wait", key])).toMatchObject({ code: 0, out: ["took this one"] });
		expect(await cli(["answer", key, "again"])).toEqual({
			code: 1,
			out: [],
			err: [`workflows: run ${key} asks no question`],
		});
	});

	it("takes the command lines of version 0.9", async () => {
		const { out, err } = await cli(["echo", "a", "--background"]);
		const key = /^run (\S+)$/.exec(out[0] ?? "")?.[1] ?? "";

		expect([out.length, err]).toEqual([1, []]);
		expect((await cli(["resume", key])).out).toEqual((await cli(["wait", key])).out);
		expect((await cli(["log", key, "--follow"])).out).toEqual((await cli(["wait", key])).out);
		expect((await cli(["show", key, "--agents"])).out).toEqual((await cli(["show", key])).out);
		expect(await cli(["sweep", key, "--yes"])).toEqual({ code: 0, out: ["no worktree to remove"], err: [] });
		expect(await cli(["--version"])).toEqual({ code: 0, out: ["1.2.3"], err: [] });
		expect(await echoed(["--", "--background"])).toMatchObject({ item: "--background" });
	});

	it("runs a script from stdin and from a file, with its arguments", async () => {
		const script = `export const meta = { args: { to: { type: "string", positional: true } } }; return "to " + args.to;`;

		expect((await cli(["-", "me"], { stdin: script })).out[1]).toBe("to me");
		await write(join(host.cwd, "mine.js"), script);
		expect((await cli(["./mine.js", "you"])).out[1]).toBe("to you");
		expect(await cli(["./none.js"])).toMatchObject({ code: 1, out: [] });
	});

	it("says where the runs of version 0.9 are, only on a machine that has some", async () => {
		const said = "Runs of version 0.9 are not here. To see or resume them: npx @vzlentin/workflows@0.9 list";

		expect((await cli(["show", "0123"])).err).toEqual([expect.stringMatching(/^workflows: .*no run 0123/)]);
		earlierState = host.cwd;
		const { code, err } = await cli(["show", "0123"]);

		earlierState = "/none";
		expect([code, err.at(-1)]).toEqual([4, said]);
	});

	it("takes the answer of resume and follows the run, from there on", async () => {
		expect(await cli(["resume", await asking(), "--answer", "that"])).toEqual({
			code: 0,
			out: ["took that"],
			err: ["second", "  after"],
		});
	});
});

describe("Ctrl+C", () => {
	it("leaves the run, which goes on", async () => {
		const stop = new AbortController();

		const { code, out, err } = await cli(["slow"], {
			interrupt: stop.signal,
			onLine: (line) => {
				if (line === "sleeping") stop.abort();
			},
		});

		const key = out[0]?.slice("run ".length) ?? "";

		expect([code, out.length]).toEqual([130, 1]);
		expect(err.at(-1)).toContain(`detached, run ${key} goes on`);
		expect((await host.show(key)).run.state).toBe("running");
		await host.stop(key);
	});
});

describe("--json", () => {
	it("gives the output of the verb, and nothing else on stdout", async () => {
		const started = await cli(["coded", "bad", "--json"]);
		const run = JSON.parse(started.out.join("\n"));

		expect(started).toMatchObject({ code: 7, err: [`run ${run.key}`] });
		expect(run).toEqual((await host.show(run.key)).run);
		expect(JSON.parse((await cli(["wait", run.key, "--json"])).out.join("\n"))).toEqual(run);
		expect(JSON.parse((await cli(["show", run.key, "--json"])).out.join("\n"))).toEqual(await host.show(run.key));
		expect(JSON.parse((await cli(["list", "--json"])).out.join("\n"))).toContainEqual(run);
	});

	it("gives the open question, the answered run and a run left behind", async () => {
		const asked = await cli(["asks", "--json"]);
		const { key, state, question } = JSON.parse(asked.out.join("\n"));

		expect([asked.code, state, question.text]).toEqual([3, "waiting", "Which?"]);
		expect(JSON.parse((await cli(["answer", key, "x", "--json"])).out.join("\n"))).toMatchObject({ key });
		const slow = JSON.parse((await cli(["slow", "--detach", "--json"])).out.join("\n"));

		expect(slow).toMatchObject({ workflow: "slow", state: "running" });
		const left = await cli(["wait", slow.key, "--json"], { interrupt: AbortSignal.abort() });

		expect(left).toMatchObject({ code: 130, err: [] });
		expect(JSON.parse(left.out.join("\n"))).toMatchObject({ key: slow.key, state: "running" });
		expect(JSON.parse((await cli(["stop", slow.key, "--json"])).out.join("\n"))).toMatchObject({ state: "stopped" });
	});
});

describe("list, show and log", () => {
	it("prints a run with its steps and the steps of its child runs", async () => {
		const key = await detached("outer");

		await cli(["wait", key]);
		const listed = (await cli(["list"])).out;

		expect(listed[0]).toBe(`${key} outer completed, result shipped exit 0 outer`);
		expect(listed.some((line) => line.startsWith(`${key}.`))).toBe(false);
		const shown = (await cli(["show", key])).out.map((line) => line.replace(/ {2}\d+s$/, ""));

		expect(shown).toEqual([
			`run ${key} outer completed, result shipped exit 0 outer`,
			"work",
			"  ✓ sh true",
			"  ✓ run inner",
			"  hello",
			`{"status":"shipped"}`,
		]);
		const { code, out } = await cli(["log", key]);
		const lines = out.map((line) => line.replace(/^\d\d:\d\d:\d\d/, "TIME").replace(/ {2}\d+s/, "  0s"));

		expect(code).toBe(0);
		expect(lines).toEqual([
			"TIME  [outer] start",
			"TIME  [outer] sh true  0s",
			"TIME  [outer/inner] start",
			"TIME  [outer/inner] sh echo no >&2; false  0s  failed",
			expect.stringMatching(/^TIME {2}\[outer\/inner\] \| .*exited with 1/),
			"TIME  [outer/inner] | no",
			"TIME  [outer/inner] completed  0s",
			"          [outer] hello",
			"TIME  [outer] shipped  0s",
		]);
	});

	it("says the step of a run that goes on and the phases to come, and no count when the rest is unknown", async () => {
		const [staged, slow] = [await detached("staged"), await detached("slow")];

		for (const key of [staged, slow]) await until(host, key, ({ steps }) => steps.length > 0);
		const lines = (await cli(["show", staged])).out;
		const at = (word: string) => lines.findIndex((line) => new RegExp(`\\b${word}\\b`).test(line));

		expect(lines.join("\n")).toContain("Step 2 of 4");
		expect(at("build")).toBeGreaterThan(-1);
		expect(at("review")).toBeGreaterThan(at("build"));
		expect(at("judge")).toBeGreaterThanOrEqual(at("review"));
		expect((await cli(["show", slow])).out.join("\n")).not.toMatch(/Step \d/);

		for (const key of [staged, slow]) await host.stop(key);
	});

	it("prints the folder of a run that started outside the cwd, and no folder for a run of the cwd", async () => {
		const elsewhere = await realpath(await mkdtemp(join(tmpdir(), "elsewhere-")));

		try {
			await host.start({ key: "elsewhere-1", workflow: "optional", script: "return 1;", cwd: elsewhere });
			const here = await detached("optional");

			await until(host, "elsewhere-1", ({ run }) => run.state === "completed");
			await cli(["wait", here]);
			const listed = (await cli(["list"])).out;
			const line = (key: string) => listed.find((each) => each.startsWith(`${key} `)) ?? "";

			expect(line("elsewhere-1")).toContain(elsewhere);
			expect(line(here)).not.toBe("");
			expect(line(here)).not.toContain(host.cwd);
		} finally {
			await rm(elsewhere, { recursive: true, force: true });
		}
	});
});

describe("attach", () => {
	it("opens the agent that works, else the last one, with its role and its workflow as the title", async () => {
		const held = Promise.withResolvers<void>();

		host.turns(async ({ prompt }) => {
			if (prompt.includes("build it")) await held.promise;

			return { text: "done" };
		});
		const key = await detached("staffed");
		const agents = ({ steps }: RunDetail) => steps.filter(({ kind }) => kind === "agent");

		const working = await until(
			host,
			key,
			(detail) =>
				agents(detail).some(
					({ label, state, conversation }) =>
						label === "implementer" && state === "running" && conversation !== undefined,
				) && agents(detail).some(({ label, state }) => label === "reviewer" && state === "done"),
		);

		const implementer = agents(working).find(({ label }) => label === "implementer");

		expect(await cli(["attach", key])).toEqual({ code: 0, out: [], err: [] });
		expect(attaches.at(-1)).toEqual({
			handle: `conversation:${implementer?.conversation}`,
			title: expect.stringMatching(/implementer.*staffed/),
		});
		expect(attaches.at(-1)?.title).not.toContain("workflow:");
		held.resolve();
		const ended = await until(host, key, ({ run }) => run.state === "completed");
		const last = agents(ended).at(-1);

		expect((await cli(["attach", key])).code).toBe(0);
		expect(attaches.at(-1)?.handle).toBe(`conversation:${last?.conversation}`);
	});
});
