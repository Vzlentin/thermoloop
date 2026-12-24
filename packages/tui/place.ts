import { execFile } from "node:child_process";

/**
 * The branch of the git checkout of the folder of the agent, which the status line shows. It reads the branch again
 * when the folder changes and after each turn, and calls `onChange` when the branch changes.
 */
export class Branch {
	name: string | undefined;
	private readonly onChange: () => void;
	/** The folder of the newest read, so that an older read does not win. */
	private folder: string | undefined;

	constructor(onChange: () => void) {
		this.onChange = onChange;
	}

	/** Read the branch of `folder`, or forget it without a folder. */
	read(folder: string | undefined): void {
		this.folder = folder;

		if (folder === undefined) {
			this.name = undefined;

			return;
		}

		execFile("git", ["branch", "--show-current"], { cwd: folder }, (error, stdout) => {
			const name = error === null && stdout.trim().length > 0 ? stdout.trim() : undefined;

			if (this.folder !== folder || name === this.name) return;
			this.name = name;
			this.onChange();
		});
	}
}
