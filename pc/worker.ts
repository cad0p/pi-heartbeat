// The timers plugin on a session's worker: the two task definitions in every
// conversation, and the four tools from the timers thing the session's agents hold.
//
// THE TASKS ARE ALWAYS INSTALLED (a HarnessPlugins extension, as the subagents'
// carrier is): stored work must resume after a restart of the Pi even if the thing
// is taken away later, and a pending task's definition has to be there for the
// harness to run it (docs/harness.md, "HarnessPlugins").
//
// THE TOOLS COME FROM THE THING: held at Global through the kind's seed, so every
// conversation is given them; a person who wants a bare Pi moves the timers thing
// away, and the tools go with it, while a timer already armed still wakes.
import { type Context, contribute, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type HeldThing,
	type OpenHarness,
	SessionHarness,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { cancelArmed, listArmed } from "./armed.ts";
import { onChanged } from "./changed.ts";
import { TimersKind } from "./contract.ts";
import { pcTimersPlugin } from "./plugin.ts";
import { TimersRemote } from "./remote.ts";
import { NO_LONG_SLEEP } from "./sleep.ts";
import { HeartbeatTask, TimerTask } from "./tasks.ts";
import { cancelTool, heartbeatTool, listTool, type OpenTimers, setTool } from "./tools.ts";

/**
 * The agent's four tools and the refusal of a long sleep, built from the things the session's agents hold (the part's body).
 *
 * EXPORTED SO THE RULES CAN BE RUN WITHOUT A BROWSER (test/units.test.ts): a part has no way to
 * be called from outside the harness, and a rule that can only be seen in a real Pi Roam is a
 * rule that is checked by somebody restarting a server.
 */
export function timersPart(things: readonly HeldThing<typeof TimersKind>[], harness: OpenTimers) {
	if (things.length === 0) return {};
	return { tools: [setTool(harness), cancelTool(harness), listTool(harness), heartbeatTool(harness)], hooks: NO_LONG_SLEEP };
}

export default defineFacet((host, self) => {
	/** The session's open harness, read at the call that needs it: a tool only runs
	 * once the harness is open, and a reload replaces it (so it is never captured). */
	let open: OpenHarness | undefined;
	const harness: OpenTimers = () => open;

	contribute(host, pcTimersPlugin.id("timers"), (inner) => {
		const session = inner.registry(SessionHarness);
		open = session.value;
		inner.on(session, ({ value }) => {
			open = value;
		});
		inner.contribute(HarnessPlugins, [
			defineExtension({ name: pcTimersPlugin.id("tasks"), tasks: [TimerTask, HeartbeatTask] }),
		]);
	});

	thingHarness(self, TimersKind, (things) => timersPart(things, harness));

	// What the page shows under the message box (web.tsx), to whoever may read the chat.
	//
	// The page names the conversation it is in; admitted is the caller's reach on THIS chat (his ticks on the session's
	// agent thing), and armed.ts answers only for a conversation of this chat — his own, a branch, a subagent's. The
	// two are separate on purpose (#11534): the admission says who may ask, the conversation check says what an answer
	// is about, and neither stands in for the other.
	host.serve(
		TimersRemote,
		(_params, _principal, _admitted, inner) => {
			const session = inner.registry(SessionHarness);
			// From the clock, so a page that saw an earlier worker's number reads again.
			const changes = inner.writable(Date.now());
			let stop = () => {};
			inner.open(
				async () => {
					stop = onChanged(() => changes.set(changes.value + 1));
				},
				() => stop(),
			);
			const durable = async (ctx: Context) => {
				// Defined: `until` answers the first value its test passes.
				const now = (await until(session, (value) => value !== undefined, ctx)) as OpenHarness;
				return now.durable;
			};
			return {
				changes: () => inner.derive([changes], ([value]) => value),
				list: async ({ conversation }, ctx) =>
					listArmed(await durable(ctx), conversationId(conversation), Date.now(), ctx),
				cancel: async ({ conversation, kind, id }, ctx) =>
					cancelArmed(await durable(ctx), conversationId(conversation), { kind, id }, ctx),
			};
		},
		{ admit: admitBySessionAccess(TimersRemote) },
	);
});
