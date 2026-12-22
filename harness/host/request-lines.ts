/**
 * The request lines of the socket: the types that the host owns, which of them keep the host from its idle exit, and
 * the check of a line, with the error that names the field that is wrong.
 */
import { IsUnion, type TSchema, Type } from "typebox";
import type { TLocalizedValidationError } from "typebox/error";
import { Pointer, Value } from "typebox/value";
import { type Request, RequestLine } from "../protocol/requests.ts";
import { EntryLine, type EntryRequest } from "./entries.ts";

const passive = () => true;
const active = () => false;

/** Whether a request with an action is a `list` or a `read`, which a widget can poll, and not a change. */
const listOrRead = (request: { readonly action: string }) => request.action === "list" || request.action === "read";

/**
 * Whether a request of each core type does not count as activity for the idle exit. Its keys are the request types that
 * the host owns.
 */
const CORE_PASSIVE = {
	hello: passive,
	list: passive,
	status: passive,
	answers: passive,
	busy: passive,
	todo: listOrRead,
	ask: listOrRead,
	spawn: active,
	send: active,
	input: active,
	wait: active,
	abort: active,
	query: active,
	watch: active,
	start: active,
	task: active,
	"wait-task": active,
	"abort-task": active,
	rename: active,
	stop: active,
} satisfies { readonly [T in Request["type"]]: (request: Extract<Request, { type: T }>) => boolean };

/** The request types that the host owns. */
export const CORE_TYPES: ReadonlySet<string> = new Set(Object.keys(CORE_PASSIVE));

/** A request line: a core request, or a line of a type that an entry serves, with that type. */
export type Line =
	| { readonly kind: "core"; readonly request: Request }
	| { readonly kind: "entry"; readonly request: EntryLine; readonly served: EntryRequest };

/**
 * Whether `line` does not count as activity for the idle exit: by the rule of its core type, or by the `passive` rule
 * of the entry that serves it.
 */
export function isPassive(line: Line): boolean {
	if (line.kind === "entry") return line.served.passive(line.request);
	// SAFETY: the rule of the type of the request takes that request.
	const rule = CORE_PASSIVE[line.request.type] as (request: Request) => boolean;

	return rule(line.request);
}

/**
 * The request of a line from a client, checked against the protocol of the host, or against the schema of the entry
 * that serves its type (see `entryLine`).
 */
export function parseLine(line: string, served: ReadonlyMap<string, EntryRequest>): Line {
	const request: unknown = JSON.parse(line);

	if (Value.Check(RequestLine, request)) return { kind: "core", request };

	if (!Value.Check(EntryLine, request)) throw new Error("Invalid request");

	return entryLine(request, served);
}

/**
 * The line of `request`, of a type that the host does not serve, or that fails the protocol of the host. A line of a
 * type that an entry serves is checked against its schema. A line that fails names its request type, and the path and
 * the rule of the first field that is wrong. A line of a type that neither the host nor an entry serves fails with
 * `no loaded entry serves request type "<type>"`.
 */
function entryLine(request: EntryLine, served: ReadonlyMap<string, EntryRequest>): Extract<Line, { kind: "entry" }> {
	const { type } = request;

	// No entry serves a type that the host owns.
	if (CORE_TYPES.has(type)) throw new Error(`Invalid ${type} request: ${branchError(RequestLine.anyOf, request)}`);
	const entry = served.get(type);

	if (entry === undefined) throw new Error(`no loaded entry serves request type "${type}"`);

	if (!Value.Check(entry.schema, request)) {
		throw new Error(`Invalid ${type} request: ${branchError(branches(entry.schema), request)}`);
	}

	return { kind: "entry", request, served: entry };
}

/** The branches of `schema`: those of a union, else the schema alone. */
function branches(schema: TSchema): readonly TSchema[] {
	return IsUnion(schema) ? schema.anyOf : [schema];
}

/**
 * The `<path>: <rule>` of the error of `request` against the branch of `schemas` that names the field: the branch of
 * the request's type, and of its action when a branch has it, with the fewest errors; on a tie, the first one wins.
 */
function branchError(schemas: readonly TSchema[], request: EntryLine): string {
	const all = schemas.map((schema) => ({ schema, errors: [...Value.Errors(schema, request)] }));
	const ofType = all.filter(({ errors }) => errors.every((error) => error.instancePath !== "/type"));
	const ofAction = ofType.filter(({ errors }) => errors.every((error) => error.instancePath !== "/action"));
	const candidates = ofAction.length > 0 ? ofAction : ofType;
	const [best] = candidates.sort((a, b) => a.errors.length - b.errors.length);
	const [error] = best?.errors ?? [];

	if (best === undefined || error === undefined) throw new Error(`Invalid ${request.type} request`);

	return requestError(best.schema, error);
}

/**
 * The `<path>: <rule>` of a request error from the `schema` of its request branch. The path has no leading slash. The
 * rule is `required` or `not allowed` for these keywords, else the description of the failing schema, else the
 * message of typebox.
 */
function requestError(schema: TSchema, error: TLocalizedValidationError): string {
	const path = error.instancePath.slice(1);

	if (error.keyword === "required") {
		const property = error.params.requiredProperties[0];

		return `${path === "" ? property : `${path}/${property}`}: required`;
	}

	if (error.keyword === "not") return `${path}: not allowed`;

	const failing: unknown = Pointer.Get(schema, error.schemaPath.slice(1));
	const description = Value.Check(Described, failing) ? failing.description : error.message;

	return `${path}: ${description}`;
}

/** A schema with a description. */
const Described = Type.Object({ description: Type.String() });
