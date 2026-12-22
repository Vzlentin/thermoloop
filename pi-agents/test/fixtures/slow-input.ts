// A Pi extension for the tests: it takes its time over each message of the user before the run starts, as other
// extensions can.
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Longer than a tick of the extension under test, and shorter than its hold after a submit. */
const INPUT_MS = 1500;

export default function slowInput(pi: ExtensionAPI): void {
	pi.on("input", () => sleep(INPUT_MS));
}
