// What the timers plugin declares to the things layer: the kind whose held thing
// gives the agent its tools and its one setting. NOTHING ELSE — a contract file is
// bundled into BOTH facets, and the server facet may import only \`@earendil-works/pi-roam/v1\`
// (measured: "@earendil-works/pi-roam/v1/worker": not available to server facets), so the
// document, the task definitions and the wake's words live in tasks.ts, which only
// the worker facet loads.
//
// WHY A THING AT ALL: in Pi Roam the agent gets tools from a PART over a held thing,
// so a tool that is always there is a seeded thing held by every session's agents —
// the same shape pc.prompt uses for its prompt section (HarnessPart's tools).
//
// WHAT IT KEEPS: \`maxWaitMinutes\`, one number — the pi CLI's \`maxBackgroundWait\` in its
// background-work.json, brought into Pi Roam where a person can change it (the
// refusal names it). The timers themselves are Durable tasks, whose sleeps the
// harness stores, so a restart of the Pi resumes them.
import { admin, editor, int, obj, opt, str, viewer, type IdOf } from "@earendil-works/pi-roam/v1";
import { messages, pcTimersPlugin } from "./plugin.ts";

/** The longest wait we accept when nobody said otherwise: the pi CLI's own default
 * for \`maxBackgroundWait\` (background-work.json, 30 minutes). */
export const DEFAULT_MAX_WAIT_MINUTES = 30;

export const TimersKind = pcTimersPlugin.thing("timers", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	// \`state\` is a MAP of field schemas, never an \`obj(...)\` (measured on pc.prompt in a
	// real sandbox: an obj reads as one schema and is refused, "state.type: expected a schema").
	state: { "max-wait-minutes": int() },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["max-wait-minutes"], atLeast: viewer },
	},
	input: obj({ "max-wait-minutes": opt(int()) }),
	/** One seeded in Pi, at Global: every session's agents hold it, so every
	 * conversation is given the timer and the heartbeat tools. */
	seed: { name: "Timers and heartbeats", input: { "max-wait-minutes": DEFAULT_MAX_WAIT_MINUTES } },
});

export type TimersId = IdOf<typeof TimersKind>;
export const TimersId = str<TimersId>();
