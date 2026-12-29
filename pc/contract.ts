// What the timers plugin declares to the things layer: the kind whose held thing
// gives the agent its tools. NOTHING ELSE — a contract file is
// bundled into BOTH facets, and the server facet may import only `@earendil-works/pi-roam/v1`
// (measured: "@earendil-works/pi-roam/v1/worker": not available to server facets), so the
// document, the task definitions and the wake's words live in tasks.ts, which only
// the worker facet loads.
//
// WHY A THING AT ALL: in Pi Roam the agent gets tools from a PART over a held thing,
// so a tool that is always there is a seeded thing held by every session's agents —
// the same shape pc.prompt uses for its prompt section (HarnessPart's tools).
//
// IT KEEPS NOTHING: the longest wait is worked out as in the pi CLI (wait-limit.ts), from
// the model's prompt cache or the person's own background-work.json. The timers themselves
// are Durable tasks, whose sleeps the harness stores, so a restart of the Pi resumes them.
import { admin, editor, type IdOf, obj, str, viewer } from "@earendil-works/pi-roam/v1";
import { messages, pcTimersPlugin } from "./plugin.ts";

export const TimersKind = pcTimersPlugin.thing("timers", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	state: {},
	ticks: { read: { label: messages.message("tickRead"), gives: [], atLeast: viewer } },
	input: obj({}),
	/** One seeded in Pi, at Global: every session's agents hold it, so every
	 * conversation is given the timer and the heartbeat tools. */
	seed: { name: "Timers and heartbeats", input: {} },
});

export type TimersId = IdOf<typeof TimersKind>;
export const TimersId = str<TimersId>();
