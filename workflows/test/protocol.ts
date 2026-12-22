import type { Static } from "@earendil-works/pi-schema";
import type { Question } from "../host.ts";
import type { VERBS, VerbName } from "../verbs.ts";
import type { FakeAnswer, FakeTurn } from "./conformance.ts";

export const PROVIDER = "fake";
/** The models of the fake provider, the default one first. */
export const MODELS = ["usual", "other"] as const;

type Input<V extends VerbName> = Static<(typeof VERBS)[V]["input"]>;

/** What the test process sends to the process of the bare host. */
export type ToHost =
	| {
			[V in VerbName]: { readonly kind: "call"; readonly id: number; readonly verb: V; readonly input: Input<V> };
	  }[VerbName]
	| { readonly kind: "idle"; readonly id: number }
	| { readonly kind: "answer"; readonly id: number; readonly answer: FakeAnswer };

export type FromHost =
	| { readonly kind: "ready" }
	| { readonly kind: "done"; readonly id: number; readonly value: unknown }
	| { readonly kind: "failed"; readonly id: number; readonly error: string }
	| { readonly kind: "turn"; readonly id: number; readonly turn: FakeTurn }
	| { readonly kind: "shown" | "hidden"; readonly question: Question };
