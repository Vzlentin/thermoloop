import { obj, plugin } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";

export const fakeMachinePlugin = plugin("fake.machine");

export const FakeMachine = fakeMachinePlugin.thing("host", {
	implements: Machine,
	version: 1,
	input: obj({}),
	ticks: {},
});

/** The folder of the machine, in the environment of the server and the workers. */
export const FOLDER = "THERMOLOOP_FAKE_MACHINE";

/** Set to `studio` in the environment of the daemon, and nowhere else. */
export const MARK = "THERMOLOOP_MACHINE";

/**
 * In the folder of the machine. While `away` is there, no daemon starts. `daemons` has the process of each one, and
 * `server` of those of the server. The next daemon of the server takes `refuse` away and does not start.
 */
export const LINK = { away: "away", daemons: "daemons", server: "server", refuse: "refuse" } as const;

// It names its process before it looks at the switch, so a cut that comes in between still finds it.
const START = `echo $$ >> "$0/${LINK.daemons}"
[ ! -e "$0/${LINK.away}" ] || exit 1
export HOME="$0/home" ${MARK}=studio
exec "$@"`;

const START_OF_SERVER = `echo $$ >> "$0/${LINK.server}"
! rm "$0/${LINK.refuse}" 2>/dev/null || exit 1
${START}`;

/** The command of a connection of a worker, or of the server, to the machine, with the daemon at `daemon`. */
export function commandOf(daemon: string | undefined, from: "worker" | "server"): readonly string[] {
	const folder = process.env[FOLDER];

	if (daemon === undefined || folder === undefined) throw new Error("the fake machine needs a daemon and a folder");

	return ["sh", "-c", from === "server" ? START_OF_SERVER : START, folder, daemon];
}
