import type { Static } from "@earendil-works/pi-schema";
import type { Question } from "../host.ts";
import type { ALL_VERBS, AnyVerbName } from "../verbs.ts";
import type { FakeAnswer, FakeTurn } from "./conformance.ts";

export const PROVIDER = "fake";

/** The models of the fake provider, the default one first. */
export const MODELS = ["usual", "other"] as const;

/** The name of the machine that the commands and the files of the bare host are on. */
export const MACHINE = "Studio";

/** Files in the folder of the bare host that its process reads. */
export const SWITCHES = {
	/** While it is there, the machine does not answer. */
	away: "away",
	/** While it is there, each command ends with an unknown error, and the machine answers. */
	broken: "broken",
	/** While it is there, the agents of the run may not use the machine, which is final for a call that needs it. */
	forbidden: "forbidden",
	/** While it is there, the machine takes the folder of no new agent. */
	refused: "refused",
	/** How many milliseconds the clock of the process is ahead. The process reads it when it starts. */
	ahead: "ahead",
} as const;

/** A turn of an agent. After an answer with `bash`, the turn comes again with what the command printed as `output`. */
export type BareTurn = FakeTurn & { readonly output: string | undefined };

/** What the test process answers to a turn. `bash` is a call of the bash tool, in the folder of the agent. */
export type BareAnswer = FakeAnswer | { readonly bash: string };

type Input<V extends AnyVerbName> = Static<(typeof ALL_VERBS)[V]["input"]>;

/** What the test process sends to the process of the bare host. */
export type ToHost =
	| {
			[V in AnyVerbName]: { readonly kind: "call"; readonly id: number; readonly verb: V; readonly input: Input<V> };
	  }[AnyVerbName]
	| { readonly kind: "idle"; readonly id: number }
	| { readonly kind: "answer"; readonly id: number; readonly answer: BareAnswer };

export type FromHost =
	| { readonly kind: "ready" }
	| { readonly kind: "done"; readonly id: number; readonly value: unknown }
	| { readonly kind: "failed"; readonly id: number; readonly error: string }
	| { readonly kind: "turn"; readonly id: number; readonly turn: BareTurn }
	| { readonly kind: "shown" | "hidden"; readonly question: Question };
