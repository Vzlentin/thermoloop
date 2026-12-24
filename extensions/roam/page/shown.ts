// What the page has read of a run.
import type { RunDetail } from "../../../packages/workflows/verbs.ts";

export type Shown =
	| { readonly kind: "loading" }
	| { readonly kind: "failed" }
	| { readonly kind: "gone" }
	| { readonly kind: "ready"; readonly detail: RunDetail };

export type Span = { readonly startedAt: number; readonly endedAt?: number | undefined };
