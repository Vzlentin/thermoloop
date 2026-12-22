/** The check of a request line of the socket, against the protocol of the host or the schema of an entry. */
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import { type Request, REQUESTS } from "../protocol/requests.ts";
import { EntryLine, type EntryRequest } from "./entries.ts";

/** The request types that the host owns. */
export const CORE_TYPES: ReadonlySet<string> = new Set(Object.keys(REQUESTS));

/** The core types that do not count as activity for the idle exit: a program polls them, or keeps them open. */
const PASSIVE: ReadonlySet<string> = new Set<Request["type"]>(["hello", "list", "status", "answers", "busy"]);

/** A request line: a core request, or a line of a type that an entry serves, with that type. */
export type Line =
	| { readonly kind: "core"; readonly request: Request }
	| { readonly kind: "entry"; readonly request: EntryLine; readonly served: EntryRequest };

/** Whether `line` does not count as activity for the idle exit. */
export function isPassive(line: Line): boolean {
	return line.kind === "entry" ? line.served.passive(line.request) : PASSIVE.has(line.request.type);
}

/** The request of a line from a client. An error names the type, and the path and the rule of the first wrong field. */
export function parseLine(line: string, served: ReadonlyMap<string, EntryRequest>): Line {
	const request: unknown = JSON.parse(line);

	if (!Value.Check(EntryLine, request)) throw new Error("Invalid request");
	const { type } = request;

	if (isCoreType(type)) {
		check(type, REQUESTS[type], request);

		// SAFETY: the schema of its type just took it.
		return { kind: "core", request: request as Request };
	}

	const entry = served.get(type);

	if (entry === undefined) throw new Error(`no loaded entry serves request type "${type}"`);
	check(type, entry.schema, request);

	return { kind: "entry", request, served: entry };
}

function isCoreType(type: string): type is Request["type"] {
	return CORE_TYPES.has(type);
}

/** Throws the first error of `request`, of the type `type`, against `schema`. */
function check(type: string, schema: TSchema, request: EntryLine): void {
	if (Value.Check(schema, request)) return;
	const [error] = Value.Errors(schema, request);
	const path = error?.instancePath.slice(1);

	const reason =
		error?.keyword === "required"
			? `${[path, error.params.requiredProperties[0]].filter((part) => part).join("/")}: required`
			: [path, error?.message].filter((part) => part).join(": ");

	throw new Error(`Invalid ${type} request: ${reason}`);
}
