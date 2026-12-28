/** What a chat's page asks of its worker: what is armed there, and to cancel it. */
import { arr, int, method, obj, oneOf, opt, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { pcTimersPlugin } from "./plugin.ts";

export const TimersRemote = pcTimersPlugin.remote("armed", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		/** Goes up when what is armed in a chat of the session has changed. */
		changes: int({ min: 0 }),
	},
	methods: {
		/** `now` is the worker's clock, which the other times are on. */
		list: method(
			obj({ conversation: ConversationKey }),
			obj({
				now: int(),
				timers: arr(obj({ id: str(), dueAt: int(), message: str() })),
				heartbeat: opt(
					obj({ id: int(), intervalSeconds: int(), message: str(), tick: int(), nextAt: int() }),
				),
			}),
		),
		/** Answers in the pi CLI's words. */
		cancel: method(
			obj({
				conversation: ConversationKey,
				kind: oneOf("timer", "heartbeat", "all"),
				/** The timer's id; empty for the other two. */
				id: str({ max: 1_000 }),
			}),
			str(),
		),
	},
	// The session's own rights: who may read a chat sees its timers, and who may stop its agent may cancel them.
	ticks: {
		read: { gives: ["changes", "list"] },
		stop: { gives: ["cancel"] },
	},
});
