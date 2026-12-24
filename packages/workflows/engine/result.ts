import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";
import { arr, compile, num, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { isObject } from "../text.ts";

/** The fields of a result object that have a meaning outside its script. The script can add others. */
const ResultObject = obj(
	{
		status: opt(str()),
		report: opt(arr(str())),
		subject: opt(str()),
		score: opt(num()),
		runId: opt(str()),
		change: opt(obj({ repository: str(), branch: str() }, { open: true })),
	},
	{ open: true },
);

export type ResultObject = JsonObject & Static<typeof ResultObject>;

const resultObject = compile(ResultObject);

/** Checks what a script returned. A value that is not an object has no fields to check. */
export function checkResult(value: JsonValue): ResultObject | Exclude<JsonValue, JsonObject> {
	if (!isObject(value)) return value;

	if (isResultObject(value)) return value;
	const [problem] = resultObject.errors(value);

	throw new Error(`the script result has a bad field: ${problem?.path} ${problem?.message}`);
}

function isResultObject(value: JsonObject): value is ResultObject {
	return resultObject.check(value);
}
