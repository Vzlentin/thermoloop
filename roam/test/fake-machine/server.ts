import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts, machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { connector } from "./connector.ts";
import { FakeMachine, fakeMachinePlugin } from "./contract.ts";

export default defineFacet((host) => {
	thingServer(host, FakeMachine, {
		implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }),
		deleted: (machine, ctx) => machineGone(machine, ctx),
	});
	contribute(host, fakeMachinePlugin.id("connector"), (self) => self.contribute(MachineHosts, connector));
});
