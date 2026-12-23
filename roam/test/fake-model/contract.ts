import { bool, method, obj, plugin, Session, SessionId } from "@earendil-works/pi-roam/v1";

export const fakePlugin = plugin("fake.model");

/** The address of the test process, in the environment of the workers. */
export const ADDRESS = "THERMOLOOP_FAKE_MODEL";

/** What a request tells the test process. */
export type ModelRequest = { readonly prompt: string; readonly model: string; readonly system: string };

/** The answer of the test process. `script` is a call of code mode, and `bash` a command of the bash tool. */
export type ModelAnswer =
	| { readonly text: string }
	| { readonly result: unknown }
	| { readonly fail: string }
	| { readonly script: string }
	| { readonly bash: string };

/** Looks into the worker of a session, for the server alone. */
export const Probe = fakePlugin.remote("probe", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { active: method(obj({}), bool()) },
});
