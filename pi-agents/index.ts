/**
 * The Pi extension over the harness: the `subagent` tool, the answers of the children as messages that start a turn,
 * the live line of the children that have not ended, and `/subagent`.
 */
import { resolve } from "node:path";
import type { UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { savedTrust } from "../harness/children/trust.ts";
import { AnswerListener } from "../harness/client/answers.ts";
import { request } from "../harness/client/client.ts";
import { displayName } from "../harness/protocol/handle.ts";
import { type ChildInfo, type Delivery, deliveryText, errorMessage } from "../harness/protocol/requests.ts";
import { runTool, TOOL_DESCRIPTION, ToolArgs, ToolOutput, type ToolScope } from "../harness/tool.ts";
import { openConversation } from "./open.ts";

/** The type of the Pi message of each source of a delivery. */
const CUSTOM_TYPES: Record<Delivery["source"], string> = { child: "subagent-answer", entry: "entry-delivery" };

/** The type of the Pi message of a reply whose deliveries have more than one type of `CUSTOM_TYPES`. */
const MIXED_TYPE = "harness-deliveries";

/**
 * The modes of Pi that end the process once the run settles. In them, the host does not hold the answers while Pi
 * works: an answer that came during the run must reach Pi before it settles.
 */
const SINGLE_RUN_MODES: ReadonlySet<ExtensionContext["mode"]> = new Set(["print", "json"]);

/** How often the live line reads the children, and a held answer looks at the editor again. */
const TICK_MS = 1000;

/** How long a submit of the user holds the answers, so that his message comes first, unless a run starts sooner. */
const SUBMIT_HOLD_MS = 2000;

/** The most children that the live line names. */
const LIVE_LIMIT = 5;

const WIDGET = "subagents";

/** The `api` of a Pi virtual model, which names no model that the host can run. */
const VIRTUAL_MODEL_API = "pi-virtual";

/** The longest name that the first message of the user gives a session. */
const MESSAGE_NAME_LENGTH = 60;

const SESSION_TRUST_NOTE =
	"The child gets no project skills (.pi/skills, .agents/skills): this project is trusted for this Pi session only, and children see only the trust saved for future sessions. To give children project skills, run /trust and choose Trust.";

/** The theme colour of a child in each state. */
const STATE_COLORS: Record<ChildInfo["state"], "warning" | "success" | "error" | "muted"> = {
	busy: "warning",
	idle: "success",
	error: "error",
	ended: "muted",
};

/** What the extension keeps for the session that runs now. */
type Session = {
	readonly ctx: ExtensionContext;
	readonly caller: string;
	readonly listener: AnswerListener;
	readonly timer: ReturnType<typeof setInterval>;
	/** Whether the host holds the answers of the children while Pi works: not in the modes of one run. */
	readonly holdsWhileBusy: boolean;
	/** Whether the session has its name for the host, or its first message of the user gave it none. */
	named: boolean;
	/** The line that the widget shows, so that a read that gives the same line does not set it again. */
	shown: string;
	reading: boolean;
};

export default function piAgents(pi: ExtensionAPI): void {
	let session: Session | undefined;
	let idle = true;
	let submittedAt = 0;
	/**
	 * The messages of the replies that are not in the transcript yet, and the function that says whether Pi took each.
	 * A message is `armed` once a run of Pi can take it: the end of that run without it means that Pi dropped it.
	 */
	const unsettled = new Map<readonly Delivery[], { armed: boolean; settle: (taken: boolean) => void }>();
	/** The replies that wait for the user to empty the editor or for a run to start, and whether they may go. */
	const held = new Set<(go: boolean) => void>();

	/** Whether an answer must wait: the session is idle, and the user types or has just submitted. */
	const userTypes = (): boolean => {
		const ctx = session?.ctx;

		if (!idle || ctx === undefined || !ctx.hasUI) return false;

		return ctx.ui.getEditorText() !== "" || Date.now() - submittedAt < SUBMIT_HOLD_MS;
	};

	const release = (go: boolean): void => {
		for (const resolve of held) resolve(go);
		held.clear();
	};

	const wake = (): void => {
		if (!userTypes()) release(true);
	};

	/** Says to each message of `unsettled` that `which` gives whether Pi took it, and forgets it. */
	const settle = (which: (details: readonly Delivery[]) => boolean, taken: boolean): void => {
		for (const [details, { settle: settled }] of unsettled) {
			if (!which(details)) continue;
			unsettled.delete(details);
			settled(taken);
		}
	};

	// The host acks a reply only when its message is in the transcript. A steer that the run does not take, after a stop
	// or Esc, is not acked, so the host gives it again as a new turn.
	const deliver = async (deliveries: readonly Delivery[]): Promise<boolean> => {
		// The host holds the answers of the children while Pi works, but a reply can cross the `busy` request that says
		// so. A refusal makes the host give it again once the run settles.
		if (!idle && session?.holdsWhileBusy && deliveries.some(({ source }) => source === "child")) return false;

		if (userTypes() && !(await new Promise<boolean>((resolve) => held.add(resolve)))) return false;
		const [type, ...others] = new Set(deliveries.map((delivery) => CUSTOM_TYPES[delivery.source]));
		const { promise, resolve } = Promise.withResolvers<boolean>();
		unsettled.set(deliveries, { armed: !idle, settle: resolve });

		pi.sendMessage(
			{
				customType: type !== undefined && others.length === 0 ? type : MIXED_TYPE,
				content: [{ type: "text", text: deliveries.map(deliveryText).join("\n\n") }],
				display: true,
				details: deliveries,
			},
			{ triggerTurn: true, deliverAs: "steer" },
		);

		return promise;
	};

	const showLive = (current: Session, children: readonly ChildInfo[] | undefined): void => {
		if (session !== current) return;
		const line = liveLine(current.ctx, children);

		if (line === current.shown) return;
		current.shown = line;
		current.ctx.ui.setWidget(WIDGET, line === "" ? undefined : [line], { placement: "belowEditor" });
	};

	const tick = async (current: Session): Promise<void> => {
		wake();

		if (!current.ctx.hasUI || current.reading) return;
		current.reading = true;

		try {
			showLive(current, await request({ type: "list", caller: current.caller }, { start: false }));
		} catch {
			showLive(current, undefined);
		} finally {
			current.reading = false;
		}
	};

	const end = (): void => {
		release(false);
		settle(() => true, false);

		if (session === undefined) return;
		session.listener.close();
		clearInterval(session.timer);

		if (session.ctx.hasUI) session.ctx.ui.setWidget(WIDGET, undefined);
		session = undefined;
	};

	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		description: TOOL_DESCRIPTION,
		parameters: ToolArgs,
		outputSchema: ToolOutput,
		executionMode: "sequential",
		async execute(toolCallId, args, signal, _onUpdate, ctx) {
			const { text, data } = await runTool(args, {
				caller: ctx.sessionManager.getSessionId(),
				callKey: toolCallId,
				...inheritedModel(pi, ctx),
				cwd: ctx.cwd,
				send: (message, aborted) => request(message, { start: true, signal: aborted }),
				signal,
			});
			const sessionTrustOnly =
				args.action === "spawn" &&
				ctx.isProjectTrusted() &&
				!savedTrust(ctx.cwd) &&
				!savedTrust(resolve(ctx.cwd, args.cwd ?? "."));
			const shown = sessionTrustOnly ? `${text}\n${SESSION_TRUST_NOTE}` : text;

			return { content: [{ type: "text", text: shown }], details: undefined, structuredContent: data };
		},
	});

	pi.registerCommand("subagent", {
		description: "Open a subagent of this session",
		handler: async (_args, ctx) => {
			const children = await request({ type: "list", caller: ctx.sessionManager.getSessionId() }, { start: true });

			if (children.length === 0) {
				ctx.ui.notify("This session has no subagents", "info");

				return;
			}

			const options = children.map((child) => `${displayName(child)}  ${child.state}`);
			const child = children[options.indexOf((await ctx.ui.select("Open a subagent", options)) ?? "")];

			if (child !== undefined) await openConversation(ctx, child);
		},
	});

	pi.on("session_start", (_event, ctx) => {
		end();
		const caller = ctx.sessionManager.getSessionId();
		const first = firstUserMessage(ctx);
		const name = pi.getSessionName() ?? (first === undefined ? undefined : messageName(first));
		// A session that spawned children starts the host, so it gets the answers that came while Pi was closed.
		const listener = new AnswerListener(caller, deliver, {
			start: hasSpawned(ctx),
			name,
			// A write to stderr would break the TUI, so a delivery that fails is a notification.
			onError: (error) => ctx.ui.notify(`Could not show an answer: ${errorMessage(error)}`, "error"),
		});
		const timer = setInterval(() => void tick(current), TICK_MS);
		timer.unref();
		const holdsWhileBusy = !SINGLE_RUN_MODES.has(ctx.mode);
		const current: Session = {
			ctx,
			caller,
			listener,
			timer,
			holdsWhileBusy,
			named: name !== undefined || first !== undefined,
			shown: "",
			reading: false,
		};
		session = current;
		void tick(current);
	});

	pi.on("input", () => {
		if (idle) submittedAt = Date.now();
	});

	pi.on("session_info_changed", ({ name }) => {
		if (session === undefined || name === undefined) return;
		session.named = true;
		void session.listener.rename(name);
	});

	pi.on("message_end", ({ message }) => {
		if (message.role === "custom") settle((details) => details === message.details, true);

		if (message.role !== "user" || session === undefined || session.named) return;
		session.named = true;
		const name = messageName(message);

		if (name !== undefined) void session.listener.rename(name);
	});

	pi.on("agent_start", () => {
		idle = false;

		for (const each of unsettled.values()) each.armed = true;
		wake();

		if (session?.holdsWhileBusy) void session.listener.busy(true);
	});

	pi.on("agent_settled", () => {
		idle = true;
		settle((details) => unsettled.get(details)?.armed === true, false);
		void session?.listener.busy(false);
	});

	pi.on("session_shutdown", end);
}

/** The line of the children of `children` that have not ended: the first `LIVE_LIMIT`, then `+<n>`. Empty for none. */
function liveLine(ctx: ExtensionContext, children: readonly ChildInfo[] | undefined): string {
	const { theme } = ctx.ui;
	const live = children?.filter(({ state }) => state !== "ended") ?? [];
	const shown = live
		.slice(0, LIVE_LIMIT)
		.map(({ name, handle, state }) => theme.fg(STATE_COLORS[state], `${name ?? handle}:${state}`));

	if (live.length > shown.length) shown.push(theme.fg("muted", `+${live.length - shown.length}`));

	return shown.join(theme.fg("dim", " | "));
}

/**
 * The model and thinking level that a spawn inherits from the session of `ctx`: its model and Pi's thinking level. A
 * virtual model names no model that the host can run, so then it is the model and thinking level of the latest response
 * after the latest model change of the branch, or none, and the host picks its default.
 */
function inheritedModel(pi: ExtensionAPI, ctx: ExtensionContext): Pick<ToolScope, "provider" | "model" | "thinking"> {
	if (ctx.model?.api !== VIRTUAL_MODEL_API) {
		return { provider: ctx.model?.provider, model: ctx.model?.id, thinking: pi.getThinkingLevel() };
	}

	for (const entry of ctx.sessionManager.getBranch().toReversed()) {
		if (entry.type === "model_change") break;

		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const { provider, model, thinkingLevel, stopReason } = entry.message;

		// A failed or aborted request can name the virtual model.
		if (stopReason !== "error" && stopReason !== "aborted") {
			return { provider, model, thinking: thinkingLevel ?? pi.getThinkingLevel() };
		}
	}

	return { provider: undefined, model: undefined, thinking: pi.getThinkingLevel() };
}

/** The first user message of the session of `ctx`, when it has one. */
function firstUserMessage(ctx: ExtensionContext): UserMessage | undefined {
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "message" && entry.message.role === "user") return entry.message;
	}

	return undefined;
}

/**
 * The name that the first message of the user gives a session that Pi did not name: its first line, trimmed and cut to
 * `MESSAGE_NAME_LENGTH` characters. An empty line gives no name.
 */
function messageName({ content }: UserMessage): string | undefined {
	const text =
		typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("");

	return text.trim().split("\n")[0]?.trim().slice(0, MESSAGE_NAME_LENGTH) || undefined;
}

/** Whether the session of `ctx` has a result of the `subagent` tool. */
function hasSpawned(ctx: ExtensionContext): boolean {
	return ctx.sessionManager
		.getEntries()
		.some(
			(entry) =>
				entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "subagent",
		);
}
