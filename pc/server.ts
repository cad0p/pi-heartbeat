// The timers thing on the server: a kind with no value of its own.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { TimersKind } from "./contract.ts";

export default defineFacet((host) => {
	thingServer(host, TimersKind, { implement: () => ({}) });
});
