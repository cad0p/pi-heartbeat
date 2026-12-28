// The agent's tools (the pi CLI's pi-heartbeat, ported): set, cancel, list and
// heartbeat, given by the timers thing the session's agents hold.
//
// EVERY WRITE IS ONE COMMIT: the conversation's document (what is armed) and the
// task that owns the sleep go in together, so list cannot say a timer is armed
// that has no task, and a cancel cannot leave a task behind.
//
// THE TOOL ANSWERS AT ONCE and the agent goes idle: the wake arrives later as its
// own turn, from the task (tasks.ts). That is the pi CLI's timer behaviour, and
// the one a parked call would break.
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { agentTool, type Context, described, int, invalid, obj, oneOf, opt, type Schema, str } from "@earendil-works/pi-roam/v1";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, type HarnessTool, type OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { changed } from "./changed.ts";
import { TimersKind } from "./contract.ts";
import { type ArmedHeartbeat, HeartbeatTask, TimersDoc, TimersMadeDoc, TimerTask, taskText } from "./tasks.ts";
import { countedSoFar, timerNumber } from "./words.ts";

/** Where the open harness comes from (the session's worker's registry): a tool
 * needs it to read what is armed and to abort the task that owns a sleep. */
export type OpenTimers = () => OpenHarness | undefined;

/** At most this many UTF-16 units in a timer id: the pi CLI's
 * MAX_LISTABLE_TIMER_ID_LENGTH, so a list entry holds the id with its reason. */
const ID_MAX = 200;

/** A timer id the pi CLI would take: no edge whitespace, no control characters
 * (pi-heartbeat's TIMER_ID_PATTERN, checked here rather than in a schema). */
function listableId(id: string): boolean {
	if (id.length === 0 || id.length > ID_MAX || id.trim() !== id) return false;
	for (const char of id) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f) return false;
	}
	return true;
}

/** Why an id is refused, or undefined when it is accepted. */
function idRefusal(id: string): string | undefined {
	if (listableId(id)) return undefined;
	if (id.length > ID_MAX) return "Refused: the id is " + id.length + " UTF-16 units long; at most " + ID_MAX + " are allowed.";
	return "Refused: an id may not be empty, start or end with a space, or hold a control character.";
}

/** Why a wait is refused, in the pi CLI's words (wait-limit.ts): the cap is the
 * timers thing's maxWaitMinutes, said by that name so a person can find it. */
function waitRefusal(kind: "timer" | "heartbeat", seconds: number, capMinutes: number): string | undefined {
	const cap = capMinutes * 60;
	if (seconds <= cap) return undefined;
	const subject = kind === "timer" ? "A timer" : "A heartbeat interval";
	return (
		"Refused: " + seconds + "s is longer than the timers thing's maxWaitMinutes, which is " + capMinutes +
		" minutes here. " + subject + " is background work, so it may not outlast that limit. Waits of " +
		capMinutes + " minutes or less are accepted; raise the setting on the timers thing to wait longer."
	);
}

/** The text a tool answers with. No tool here declares a structured output: a code mode script would then get that
 * object and never these words, and in the pi CLI it gets the words. */
function saying(text: string) {
	return { output: [{ type: "text" as const, text }] };
}

/** `defineTool` for a tool that answers in words alone: its own types ask every tool for a structured output or `direct`. */
const wordsTool = defineTool as unknown as <T>(tool: {
	readonly name: string;
	readonly description: string;
	readonly parameters: Schema<T>;
	readonly replay?: "safe";
	execute(args: T, api: ToolExecutionApi, context: Context): Promise<ReturnType<typeof saying>>;
}) => HarnessTool;

/** When a moment is, counted from now, the way the pi CLI says it: "in 42s", "in 3 min". */
function inWords(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 90) return "in " + seconds + "s";
	return "in " + Math.round(seconds / 60) + " min";
}

export function setTool(cap: () => number, open: OpenTimers) {
	return wordsTool({
		name: agentTool(TimersKind.name, "set"),
		description:
			"Sets a non-blocking timer. Answers at once — you go idle and the person can chat while you wait. " +
			"When it fires you are woken with the message, as a turn of its own. " +
			"Use this instead of waiting in bash (no sleep, no polling). Several timers may run at once, each named.",
		parameters: obj({
			seconds: described(int({ min: 1 }), "How long to wait, in seconds: at most the timers thing's maxWaitMinutes."),
			message: described(str({ min: 1 }), "What to tell the woken agent: what you are waiting for and what to do next."),
			id: opt(described(str({ min: 1 }), "A name to cancel it by later; one is made when left out.")),
		}),
		execute: async ({ seconds, message, id }, api, context) => {
			const refusal = waitRefusal("timer", seconds, cap());
			if (refusal !== undefined) throw invalid("args", refusal);
			if (id !== undefined) {
				const why = idRefusal(id);
				if (why !== undefined) throw invalid("args", why);
			}
			const dueAt = api.now() + seconds * 1000;
			const made = await api.commit(async (tx) => {
				const fork = (await tx.conversation(api.conversationId))?.parent !== undefined;
				const doc = await tx.doc(TimersDoc, api.conversationId);
				const made = await tx.doc(TimersMadeDoc, api.conversationId);
				// A fork that brought no number may come from a chat that didn't keep one: its transcript names old timers.
				const counted = made.highest > 0 || (doc.counted === true && !fork);
				const highest = countedSoFar(counted ? made.highest : undefined, Object.keys(doc.timers));
				const timer = id ?? "timer-" + (highest + 1);
				if (id !== undefined && doc.timers[timer] !== undefined)
					throw invalid("args", "a timer [" + timer + "] is armed here already: cancel it first, or give another id");
				const task = await tx.createTask(
					TimerTask,
					{ timer, seconds, message, dueAt },
					{ ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true },
				);
				doc.timers[timer] = { dueAt, seconds, message, task: taskText(task) };
				made.highest = id === undefined ? highest + 1 : Math.max(highest, timerNumber(timer));
				return { timer };
			}, context);
			changed();
			// THE CLI's OWN WORDS (pi-heartbeat's timer tool): the id, the seconds, the message in double
			// quotes, and the one line about going idle. Nothing invented beside them.
			return saying(
				"Timer [" + made.timer + "] set for " + seconds + "s. " +
					'You will be woken up with: "' + message + '". Finish your response — the person can chat freely while waiting.',
			);
		},
	});
}

export function cancelTool(open: OpenTimers) {
	return wordsTool({
		name: agentTool(TimersKind.name, "cancel"),
		description:
			"Cancels one armed timer by its id, so it never wakes you. Answers whether it was armed; " +
			"a timer that already fired, or was cancelled, is not an error.",
		parameters: obj({ id: described(str({ min: 1 }), "The timer's id: from set's answer or from list.") }),
		execute: async ({ id }, api, context) => {
			const harness = open();
			if (harness === undefined) throw invalid("args", "this chat's worker is not open: nothing is armed to cancel");
			const now = await harness.durable.snapshot(TimersDoc, api.conversationId, context);
			const armed = now?.timers[id];
			if (armed === undefined) return saying("No timer [" + id + "] is armed here (nothing was cancelled).");
			await harness.durable.abortTask(armed.task as unknown as TaskId, context);
			await api.commit(async (tx) => {
				const doc = await tx.doc(TimersDoc, api.conversationId);
				delete doc.timers[id];
			}, context);
			changed();
			return saying("Timer [" + id + "] cancelled: it will not wake you.");
		},
	});
}

export function listTool(open: OpenTimers) {
	return wordsTool({
		name: agentTool(TimersKind.name, "list"),
		description:
			"Lists what is armed in this chat: every timer with its id and how long until it fires, and the heartbeat " +
			"if one runs, with its interval and how many ticks it has made.",
		parameters: obj({}),
		replay: "safe",
		execute: async (_args, api, context) => {
			const harness = open();
			const now =
				harness === undefined ? undefined : await harness.durable.snapshot(TimersDoc, api.conversationId, context);
			const timers = Object.entries(now?.timers ?? {});
			const heartbeat = now?.heartbeat;
			const lines: string[] = [];
			if (timers.length === 0) lines.push("No timer is armed here.");
			for (const [id, armed] of timers) {
				lines.push("Timer [" + id + "] fires " + inWords(armed.dueAt - api.now()) + ", saying: " + armed.message);
			}
			if (heartbeat === undefined) lines.push("No heartbeat is running here.");
			else {
				lines.push(
					"Heartbeat #" + heartbeat.id + " every " + heartbeat.intervalSeconds + "s, " + heartbeat.tick +
						" ticks so far, saying: " + heartbeat.message,
				);
			}
			return saying(lines.join("\n"));
		},
	});
}

export function heartbeatTool(cap: () => number, open: OpenTimers) {
	return wordsTool({
		name: agentTool(TimersKind.name, "heartbeat"),
		description:
			"Starts, stops or reads a periodic heartbeat: every interval you are woken with the message, so you can check " +
			"a long job. Answers at once — you go idle between pings. Only one heartbeat runs in a chat; starting one stops " +
			"the previous. Stop it when the work you watch is done.",
		parameters: obj({
			action: oneOf("start", "stop", "status"),
			interval_seconds: opt(
				described(
					int({ min: 1 }),
					"Seconds between pings (60 when left out, at least 10): at most the timers thing's maxWaitMinutes.",
				),
			),
			message: opt(described(str({ min: 1 }), "What each ping should say: what to check and what to do with it.")),
		}),
		execute: async ({ action, interval_seconds, message }, api, context) => {
			const harness = open();
			if (harness === undefined) throw invalid("args", "this chat's worker is not open: no heartbeat can run");
			const armedNow = await harness.durable.snapshot(TimersDoc, api.conversationId, context);
			const running = armedNow?.heartbeat;
			// THE WORDS ARE THE pi CLI's (pi-heartbeat's status branch), because Pier asked for the CLI's
			// behaviour and the text is what he reads: one em dash, "Message:" then the words, and — with
			// no heartbeat — the timers that are armed, which the CLI lists there too.
			if (action === "status") {
				if (running === undefined) {
					const ids = Object.keys(armedNow?.timers ?? {});
					return saying("No heartbeat active. Active timers: " + (ids.length ? ids.join(", ") : "none") + ".");
				}
				return saying(
					"Heartbeat #" + running.id + " active — every " + running.intervalSeconds + "s, " + running.tick +
						' ticks so far. Message: "' + running.message + '"',
				);
			}
			if (action === "stop") {
				if (running === undefined) return saying("No heartbeat was running.");
				await harness.durable.abortTask(running.task as unknown as TaskId, context);
				await api.commit(async (tx) => {
					const doc = await tx.doc(TimersDoc, api.conversationId);
					delete doc.heartbeat;
				}, context);
				changed();
				return saying("Heartbeat #" + running.id + " stopped after " + running.tick + " ticks.");
			}
			const intervalSeconds = interval_seconds ?? 60;
			if (intervalSeconds < 10) throw invalid("args", "a heartbeat's interval is at least 10 s");
			const refusal = waitRefusal("heartbeat", intervalSeconds, cap());
			if (refusal !== undefined) throw invalid("args", refusal);
			const words = message ?? "Periodic status check";
			if (running !== undefined) await harness.durable.abortTask(running.task as unknown as TaskId, context);
			const startedAt = api.now();
			const made = await api.commit(async (tx) => {
				const doc = await tx.doc(TimersDoc, api.conversationId);
				// THE NUMBER KEEPS COUNTING, as the CLI's counter does: a stop deletes the record, so the
				// next heartbeat after one is #2, not #1 again — a person reads "#N" and expects it to move.
				const id = (armedNow?.heartbeats ?? running?.id ?? 0) + 1;
				doc.heartbeats = id;
				const task = await tx.createTask(
					HeartbeatTask,
					{ heartbeat: id, intervalSeconds, message: words, startedAt },
					{ ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true },
				);
				const armed: ArmedHeartbeat = {
					id,
					intervalSeconds,
					message: words,
					tick: 0,
					startedAt,
					nextAt: startedAt + intervalSeconds * 1000,
					task: taskText(task),
				};
				doc.heartbeat = armed;
				return { id };
			}, context);
			changed();
			return saying(
				"Heartbeat #" + made.id + " started — pinging every " + intervalSeconds + "s. " +
					'Message: "' + words + '". Use heartbeat(action: "stop") to cancel. ' +
					"Finish your response — the person can chat freely.",
			);
		},
	});
}
