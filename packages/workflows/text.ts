import { createHash } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";

/** The most bytes of a command's output that an error message keeps. */
const KEPT_BYTES = 4096;

/** The first 16 hex characters of the SHA-256 of `text`. */
export function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** `value` as JSON: fields that are undefined are left out, and undefined itself is null. */
export function toJson(value: unknown): JsonValue {
	return JSON.parse(JSON.stringify(value) ?? "null");
}

/** `toJson` of an object. */
export function toObject(value: Readonly<Record<string, unknown>>): JsonObject {
	return JSON.parse(JSON.stringify(value));
}

export function isObject(value: JsonValue | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The first line of `text` that is not blank, without its leading `#`. */
export function subjectOf(text: string): string {
	const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";

	return line.replace(/^#+/, "").trim();
}

/** The first line of `text`, cut for a label. */
export function labelOf(text: string): string {
	const line = Array.from(subjectOf(text));

	return line.length <= 80 ? line.join("") : `${line.slice(0, 79).join("")}…`;
}

/** The end of `text` that fits in an error message, from a line start when it has one. */
export function tailOf(text: string): string {
	const bytes = Buffer.from(text);

	if (bytes.length <= KEPT_BYTES) return text;
	const end = bytes.subarray(-KEPT_BYTES).toString();
	const line = end.indexOf("\n");
	const kept = line === -1 ? end.replace(/^\uFFFD+/, "") : end.slice(line + 1);

	return `[… ${bytes.length - Buffer.byteLength(kept)} bytes cut]\n${kept}`;
}
