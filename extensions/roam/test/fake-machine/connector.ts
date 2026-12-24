import {
	Connection,
	connectionFetch,
	piEnvDaemons,
	placedFolder,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/server";
import { keptTerminals, type MachineConnector } from "@earendil-works/pi-roam/v1/server/environments";
import { commandOf, FakeMachine } from "./contract.ts";

export const connector: MachineConnector = {
	kind: FakeMachine.name,
	async connect(machine, context) {
		const connection = new Connection({ command: commandOf(piEnvDaemons().local, "server") });

		try {
			const info = await connection.info(context.abortSignal);
			const env = new RemoteExecutionEnv({ connection, id: `fake:${machine}`, cwd: "/" });
			const home = await placedFolder(env, info.home, context);

			if (!home.ok) throw home.error;
			const http = connectionFetch(connection);

			return {
				host: {
					env,
					home: home.value,
					hidden: [],
					platform: "posix",
					uploads: remoteUploadsDir(info),
					terminals: keptTerminals(connection),
					fetch: http.fetch,
				},
				close() {
					http.close();
					void connection.close();
				},
			};
		} catch (error) {
			void connection.close();
			throw error;
		}
	},
};
