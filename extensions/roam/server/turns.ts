// Work that must go one after the other.

export type Turns = Map<string, Promise<unknown>>;

/** Does `work` after the last work of `key` in `turns`, also when that one failed. */
export async function inTurn<T>(turns: Turns, key: string, work: () => Promise<T>): Promise<T> {
	const turn = (turns.get(key) ?? Promise.resolve()).then(work, work);

	turns.set(key, turn);

	try {
		return await turn;
	} finally {
		if (turns.get(key) === turn) turns.delete(key);
	}
}
