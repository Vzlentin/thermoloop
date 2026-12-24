// As the entry of an SSH host, each environment is there at once, and only its first call connects.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import {
	chord,
	Connection,
	connectionFetch,
	openProcess,
	piEnvDaemons,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { commandOf, FakeMachine, fakeMachinePlugin } from "./contract.ts";

export default defineFacet((host, self) => {
	thingHarness(self, FakeMachine);
	contribute(host, fakeMachinePlugin.id("envs"), (part) => {
		const opened = part.open(
			async () => {
				const connection = new Connection({ command: commandOf(piEnvDaemons().local, "worker") });

				return { connection, http: connectionFetch(connection) };
			},
			({ connection, http }) => {
				http.close();
				void connection.close();
			},
		);

		part.contribute(MachineEnvs, [
			{
				kind: FakeMachine.name,
				env: async (machine, _workspace, { folder }, context) => {
					// An SSH host asks the server where it is, which needs the host of the worker in the context.
					await chord(async () => undefined, context);

					return new RemoteExecutionEnv({ connection: opened.value.connection, id: `fake:${machine}`, cwd: folder });
				},
				process: (_machine, _workspace, { folder }, options) =>
					openProcess(opened.value.connection, { ...options, cwd: folder }),
				fetch: (_machine, _workspace, input, init) => opened.value.http.fetch(input, init),
				uploads: async (_machine, _workspace, context) =>
					remoteUploadsDir(await opened.value.connection.info(context.abortSignal)),
			},
		]);
	});
});
