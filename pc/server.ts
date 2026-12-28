// The timers thing on the server: the kind over the things layer, with one value
// per thing and no storage code of this plugin's own (data.md, "thingValue").
//
// THE ONE VALUE IS THE CAP. The pi CLI reads `maxBackgroundWait` from its
// background-work.json on every call (pi-heartbeat's wait-limit.ts); in Pi Roam
// the cap belongs to the thing the session's agents hold, so a person changes it
// on the timers thing instead of in a file, and the refusal names it by that name.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { int } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { DEFAULT_MAX_WAIT_MINUTES, TimersKind } from "./contract.ts";
import { pcTimersPlugin } from "./plugin.ts";

/** The longest a timer or a heartbeat interval may be, in minutes: 30 until changed. */
const MaxWaitMinutes = pcTimersPlugin.thingValue(TimersKind, "max-wait-minutes", {
	version: 1,
	schema: int(),
	empty: DEFAULT_MAX_WAIT_MINUTES,
});

export default defineFacet((host) => {
	thingServer(host, TimersKind, {
		values: [MaxWaitMinutes],
		implement: ({ thing, self }) => {
			const maxWait = MaxWaitMinutes.at(self, thing);
			return { "max-wait-minutes": () => maxWait.value };
		},
	});
});
