// The lines that the command prints of a run.
import { countOf } from "../../workflows/phases.ts";
import { checkResult } from "../../workflows/result.ts";
import { isObject, toJson } from "../../workflows/text.ts";
import type { RunDetail, RunView, StepView } from "../../workflows/verbs.ts";

const ERROR_LINES = 5;
const MARKS = { running: "◉", done: "✓", failed: "✗" } as const;
const TO_COME = "○";

/** What a run that is no longer running says: its output, a note about it, and the exit code of the command. */
export type Outcome = { readonly output: readonly string[]; readonly note: readonly string[]; readonly code: number };

export function outcomeOf(run: RunView): Outcome {
	const { key, title, state, question, error, exit = 0 } = run;

	switch (state) {
		case "running":
			return { output: [], note: [`run ${key} still runs`], code: 0 };
		case "waiting":
			return { output: [question?.text ?? ""], note: [`answer with: workflows answer ${key} <text>`], code: 3 };
		case "completed":
			return { output: reportOf(run), note: [], code: exit };
		case "failed":
			return { output: [], note: [`failed ${title}: ${error ?? "no reason"}`], code: 1 };
		case "stopped":
			return { output: [], note: [`stopped ${title}`], code: 1 };
	}
}

/** The `report` of the result, else the result: a string as it is, any other value as JSON. */
export function reportOf(run: RunView): readonly string[] {
	const result = checkResult(toJson(run.result));

	if (result === null) return [];

	if (isObject(result) && result.report !== undefined) return result.report;

	return [typeof result === "string" ? result : JSON.stringify(result)];
}

/** `<key> <workflow> <state> <title>`. */
export function runLine(run: RunView): string {
	const { key, workflow, state, title, exit } = run;
	const status = statusOf(run);
	const result = status === undefined ? "" : `result ${status} `;

	return `${key} ${workflow} ${state}${exit === undefined ? "" : `, ${result}exit ${exit}`} ${title}`;
}

function statusOf({ result }: RunView): string | undefined {
	const value = checkResult(toJson(result));

	return isObject(value) ? value.status : undefined;
}

/** `Step 4 of 6` of a run whose rest is known. */
export function countText(run: RunView): string | undefined {
	const count = countOf(run);

	return count && `Step ${count.step} of ${count.total}`;
}

/** The lines of `stepLines`, then the outcome of the run. */
export function showLines(detail: RunDetail): string[] {
	const { output, note } = outcomeOf(detail.run);

	return [...stepLines(detail), ...output, ...note];
}

/** The run, its count, its steps under their phases, the phases to come, and the log of its script. */
export function stepLines({ run, steps, log }: RunDetail): string[] {
	const count = countText(run);
	const lines = [`run ${runLine(run)}`, ...(count === undefined ? [] : [count])];
	const toCome = count === undefined ? [] : (run.next ?? []);
	let phase: string | undefined;

	for (const step of steps) {
		if (step.phase !== undefined && step.phase !== phase) lines.push(step.phase);
		phase = step.phase;
		lines.push(`  ${MARKS[step.state]} ${stepText(step)}`, ...errorLines(step.error).map((line) => `    ${line}`));
	}

	if (run.phase !== undefined && run.phase !== phase) lines.push(run.phase);

	lines.push(...toCome.map((title) => `${TO_COME} ${title}`));

	return [...lines, ...log.map((line) => `  ${line}`)];
}

/**
 * What a run did, with the time of each line. `path` is the workflows from the root run to this one, and `child` gives
 * the lines of a child run, which take the place of its step.
 */
export async function logLines(
	{ run, steps, log }: RunDetail,
	path: string,
	child: (key: string, path: string) => Promise<readonly string[]>,
): Promise<string[]> {
	const at = (time: number | undefined, text: string) => `${clock(time)}  [${path}] ${text}`;
	const lines = [at(run.startedAt, "start")];

	for (const step of steps) {
		if (step.run !== undefined) {
			lines.push(...(await child(step.run, `${path}/${step.label}`)));
			continue;
		}

		const state = step.state === "done" ? "" : `  ${step.state}`;

		lines.push(
			at(step.startedAt, `${stepText(step)}${state}`),
			...errorLines(step.error).map((line) => at(step.endedAt, line)),
		);
	}

	// The record has no time for the lines of the script.
	lines.push(...log.map((line) => at(undefined, line)));

	if (run.state === "running") return lines;
	const end = `${statusOf(run) ?? run.state}${durationOf(run)}`;

	return [...lines, at(run.endedAt, end), ...errorLines(run.error).map((line) => at(run.endedAt, line))];
}

function stepText(step: StepView): string {
	return `${step.kind} ${step.label}${durationOf(step)}`;
}

/** The end of an error, where a command says what went wrong. */
function errorLines(error: string | undefined): string[] {
	return (error?.trimEnd().split("\n") ?? []).slice(-ERROR_LINES).map((line) => `| ${line}`);
}

function durationOf({ startedAt, endedAt }: Pick<RunView, "startedAt" | "endedAt">): string {
	if (endedAt === undefined) return "";
	const seconds = Math.round((endedAt - startedAt) / 1000);
	const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
	const pad = (value: number) => String(value).padStart(2, "0");

	if (hours > 0) return `  ${hours}h${pad(minutes)}m`;

	return minutes > 0 ? `  ${minutes}m${pad(seconds % 60)}s` : `  ${seconds}s`;
}

function clock(time: number | undefined): string {
	return time === undefined ? " ".repeat(8) : new Date(time).toTimeString().slice(0, 8);
}
