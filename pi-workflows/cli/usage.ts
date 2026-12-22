import { type ParseArgsConfig, parseArgs } from "node:util";

/** Bad usage: the command prints the message with `usage` and exits 2. */
export class UsageError extends Error {
	readonly usage: string;

	constructor(message: string, usage: string) {
		super(message);
		this.usage = usage;
	}
}

type Options = NonNullable<ParseArgsConfig["options"]>;

/** The flags and the other words of `args`. Any flag that `options` does not have is bad usage. */
export function parseFlags<const T extends Options>(args: readonly string[], options: T, usage: string) {
	try {
		return parseArgs({ args: [...args], options, allowPositionals: true, strict: true });
	} catch (error) {
		if (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")) {
			throw new UsageError(error.message, usage);
		}

		throw error;
	}
}
