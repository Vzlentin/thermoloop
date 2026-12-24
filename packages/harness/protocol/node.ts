const LEAST = 24;

/** Throws on a Node that cannot run the host, with what to do. */
export function requireNode(version = process.versions.node): void {
	if (Number.parseInt(version, 10) >= LEAST) return;

	throw new Error(`Node ${LEAST} or later is needed, and this is Node ${version}. Update Node, then try again.`);
}
