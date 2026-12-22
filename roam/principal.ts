// The types of Pi Roam that name its principal, taken from functions that use them. The workflows need stricter options
// of TypeScript than Pi Roam has, and under these its own names do not check.
import type { serveToolSwitches } from "@earendil-works/p4/v1/server/harness";
import type { chord } from "@earendil-works/p4/v1/worker";

/** The context of a call on this host, as Pi Roam's `Ctx<P4Principal>`. */
export type RootCtx = Parameters<Parameters<typeof chord>[0]>[0];

/** The host of a server facet, as Pi Roam's `FacetHost<P4Principal>`. */
export type ServerHost = Parameters<typeof serveToolSwitches>[0];

export type Principal = NonNullable<RootCtx["principal"]>;
