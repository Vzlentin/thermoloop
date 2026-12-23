// The names of the plugin on the page: the run beside a chat, and which runs opened there by themselves.
import { plugin } from "@earendil-works/pi-roam/v1/web";
import { thermoloopPlugin } from "../plugin.ts";
import type { RunSpot } from "./pages.ts";

const web = plugin(thermoloopPlugin.name);

export const RunPart = web.sidePart<RunSpot>("run");
export const OpenedRuns = web.pageSlot<boolean>("opened-runs", { initial: false });
