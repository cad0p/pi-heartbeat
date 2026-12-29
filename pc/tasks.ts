// The two Durable tasks behind the tools, the document that says what is armed,
// and the words a wake uses. WORKER ONLY: a contract file is bundled into the
// server facet too, and the server may not import @earendil-works/pi-roam/v1/worker
// (measured: "not available to server facets"), so nothing here is named by
// contract.ts.
//
// WHY A TASK AND NOT A PARKED CALL: a parked tool call holds the run, so the agent
// would be busy while it waits; the pi CLI's timer answers at once and the agent
// goes idle, and the wake arrives as a turn of its own. A background task of the
// conversation does exactly that: the tool returns, the task sleeps (its sleep is
// STORED, so a restart of the Pi resumes it — pi-durable README, "Sleeping and
// Waking Up"), and on waking it admits an input to the conversation.
//
// A TURN ALREADY RUNNING: the input is admitted with whenBusy "steer", so the agent
// reads it after the tools it runs now, as in the pi CLI (pi.sendMessage with
// triggerTurn steers a busy agent). A person's Stop before that keeps it queued
// (docs/sessions.md:324); one after it ends the run that had read it, and the wake
// stays in the chat for the next run.
import { inputDraft, type InputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { defineDoc, defineTask, type TaskId } from "@earendil-works/pi-roam/v1/worker";
import { changed } from "./changed.ts";
import { pcTimersPlugin } from "./plugin.ts";
import { heartbeatText, timerText } from "./words.ts";

/** One armed timer as the conversation's document keeps it: enough for list to say
 * what is coming and for cancel to stop the task that owns the sleep. */
export type ArmedTimer = {
	/** When it fires (the harness clock, ms). */
	readonly dueAt: number;
	readonly seconds: number;
	readonly message: string;
	/** The Durable task asleep until dueAt: the one cancel aborts. */
	readonly task: string;
};

/** The running heartbeat (at most one, as in the pi CLI). */
export type ArmedHeartbeat = {
	/** Its number: #1, #2, and so on in this conversation (the pi CLI's heartbeat id). */
	readonly id: number;
	readonly intervalSeconds: number;
	readonly message: string;
	/** Ticks delivered so far. */
	readonly tick: number;
	readonly startedAt: number;
	/** When it pings next (the harness clock, ms); absent on one started before this was kept. */
	nextAt?: number;
	readonly task: string;
};

/** What is armed in one conversation. A document, so it is committed together with
 * the task that owns the sleep: what list says cannot outlive what is really armed. */
export type TimersState = {
	timers: { [id: string]: ArmedTimer };
	heartbeat?: ArmedHeartbeat;
	/** The last heartbeat's number: the pi CLI keeps counting after a stop, and so does this. */
	heartbeats?: number;
	/** Set from the start where TimersMadeDoc has counted every timer; absent in a chat that armed some before it did. */
	readonly counted?: boolean;
};

export const TimersDoc = defineDoc<TimersState>({
	kind: pcTimersPlugin.id("armed"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ timers: {}, counted: true }),
	// Rewritten whole whenever it changes: the document is the only state.
	checkpointWhen: () => true,
});

/**
 * The highest `timer-N` this chat has had. A number is never given twice, so an old "cancel timer-1" can't hit a new
 * timer. Apart from TimersDoc because a fork starts with nothing armed but goes on counting: its transcript names the
 * timers from before.
 */
export const TimersMadeDoc = defineDoc<{ highest: number }>({
	kind: pcTimersPlugin.id("made"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ highest: 0 }),
	checkpointWhen: () => true,
});

/** How a wake speaks: the plugin's own voice, never a person's (the input's author
 * says who sent it, and a timer is nobody's message — the author a webhook's news
 * takes, InputAuthor's plugin kind). */
export const WAKER: InputAuthor = { kind: "plugin", plugin: pcTimersPlugin.name, name: "Timer" };

/** A task id as the document stores it (a document holds JSON). */
export function taskText(id: TaskId): string {
	return String(id);
}

// The words moved to words.ts (lane bb-parity, 2026-12-23): bb's durable half says a
// timer's wake with the same bytes, and a second spelling is how two apps drift while both look green.
// IMPORTED at the top, not only passed on: `export … from` gives this file no names of its own, and every wake of a
// Pi Roam chat failed with "timerText is not defined" until 2026-12-24.

/** What a timer task carries: its name, its wait, its words, and when it is due
 * (the harness clock: a restart past the due time wakes it at once). */
export type TimerInput = {
	readonly timer: string;
	readonly seconds: number;
	readonly message: string;
	readonly dueAt: number;
};

/** A timer's phase: waiting for its due time, then delivering the wake. */
export type TimerState = { readonly phase: "wait" } | { readonly phase: "deliver" };

/** What a timer task comes to: nothing (its wake is the answer). */
export type TimerResult = null;

/** Ended: its one job is done, or its timer is no longer armed. */
const DONE = { status: "terminal", outcome: { status: "completed", result: null } } as const;

/** Ended by a cancel: a task an abort reached ends with this. */
const ABORTED = { status: "terminal", outcome: { status: "aborted" } } as const;

/** The wake a timer or a heartbeat delivers: an input by the plugin, read at the next step
 * of a run under way (steer), admitted once per wake whatever a replay does (requestId).
 *
 * THE REQUEST ID CARRIES THE TICK, NOT ONLY THE TASK: Durable's requestId is a deduplication
 * key scoped to the conversation (pi-durable, "SubmissionRecordBase.requestId"), so the task's
 * id alone made the FIRST ping the only one — every later tick was dropped as a replay, with no
 * error anywhere. MEASURED, in a real pinned Pi Roam (build 202612210324): a 10 s heartbeat
 * delivered tick 1 and then nothing for sixty seconds; the task was healthy the whole time
 * (its phases kept running) and the tool's answer had been fine. A retried tick keeps the same
 * id, so a replay of one tick still admits once. */
function wakeDraft(taskId: TaskId, text: string, tick?: number) {
	return {
		...inputDraft(WAKER, text, []),
		whenBusy: "steer" as const,
		requestId: "pc-timers:" + String(taskId) + (tick === undefined ? "" : ":" + String(tick)),
	};
}

export const TimerTask = defineTask<TimerInput, TimerState, TimerResult>({
	name: pcTimersPlugin.id("timer"),
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: (task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "sleeping",
					// Due already (a restart that outlived it): wake at the next pass.
					until: Math.max(task.input.dueAt, runtime.now()),
					checkpoint: { phase: "deliver" },
				}),
				context,
			),
		deliver: async (task, runtime, context) => {
			const { timer, seconds, message } = task.input;
			const target = await runtime.conversation(runtime.conversationId, context);
			await runtime.commit(async (tx) => {
				const doc = await tx.doc(TimersDoc, runtime.conversationId);
				const armed = doc.timers[timer];
				// Cancelled while it slept (or another timer took the id): nothing to say.
				if (armed === undefined || armed.task !== taskText(runtime.taskId)) return DONE;
				if (target !== undefined) await target.admit(tx, wakeDraft(runtime.taskId, timerText(timer, seconds, message)));
				delete doc.timers[timer];
				return DONE;
			}, context);
			changed();
		},
	},
	abort: async (_task, runtime, context) => {
		await runtime.commit(async (tx) => {
			// The tool that cancels it already took the record; a task aborted another way
			// (a person's Stop does not reach a background task) leaves it here.
			const doc = await tx.doc(TimersDoc, runtime.conversationId);
			for (const [id, armed] of Object.entries(doc.timers)) {
				if (armed.task === taskText(runtime.taskId)) delete doc.timers[id];
			}
			return ABORTED;
		}, context);
		changed();
	},
});

/** What a heartbeat carries: its number, its interval, its words, when it started. */
export type HeartbeatInput = {
	readonly heartbeat: number;
	readonly intervalSeconds: number;
	readonly message: string;
	readonly startedAt: number;
};

/** A heartbeat's phase: the wait before its FIRST ping, then the ping every interval.
 *
 * WHY A WAIT PHASE AND NOT A TICK AT CREATION: the pi CLI arms a heartbeat with `setInterval`, so its
 * first ping comes one interval after the start, never at once. A tick phase at creation pinged
 * immediately (measured on pier 2026-12-23: "Heartbeat started" and tick 1 in the same minute, then
 * 5 minutes apart — while Pier asked for the CLI's behaviour). The wait is a STORED sleep to
 * `startedAt + interval`, so a restart inside the first interval resumes what REMAINS of that wait
 * rather than starting a fresh one (and a restart past it wakes at once for one catch-up ping, as the
 * CLI's own resume does). */
export type HeartbeatState =
	| { readonly phase: "first"; readonly tick: 1 }
	| { readonly phase: "tick"; readonly tick: number };

/** What a heartbeat comes to: nothing (a stopped one just ends). */
export type HeartbeatResult = null;

export const HeartbeatTask = defineTask<HeartbeatInput, HeartbeatState, HeartbeatResult>({
	name: pcTimersPlugin.id("heartbeat"),
	version: 1,
	// The first ping comes after one interval, as the pi CLI's setInterval does.
	initial: () => ({ phase: "first", tick: 1 }),
	phases: {
		first: async (task, runtime, context) => {
			await runtime.commit(async (tx) => {
				// ONE INTERVAL ON THE HARNESS'S OWN CLOCK, not arithmetic across two clocks: the tool's
				// `startedAt` comes from the tool's `api.now()`, and a millisecond base that differs by a
				// few seconds turned a 20 s wait into 11 s (measured, 2026-12-23). `runtime.now()` is the
				// clock Durable compares `until` against, so the wait is exactly one interval.
				// A RESTART inside this interval resumes WHAT REMAINS: the sleep is stored with its
				// `until`, and Durable does not re-run this phase to resume it. A restart past it wakes
				// at once — one catch-up ping, then the regular phase, as the CLI's own resume does.
				const until = runtime.now() + task.input.intervalSeconds * 1000;
				const doc = await tx.doc(TimersDoc, runtime.conversationId);
				if (doc.heartbeat?.task === taskText(runtime.taskId)) doc.heartbeat.nextAt = until;
				return { status: "sleeping", until, checkpoint: { phase: "tick", tick: 1 } };
			}, context);
			changed();
		},
		tick: async (task, runtime, context) => {
			const { heartbeat, intervalSeconds, message, startedAt } = task.input;
			// THE PHASE STATE IS `task.state.checkpoint`, NOT `task.state`: a running task's `state` is
			// Durable's own record — `{ status: "running", checkpoint: <the phase state> }` — so
			// `const { tick } = task.state` is `undefined` at run time (the plugin bundle is not
			// typechecked, so nothing refused it). MEASURED in a real pinned Pi Roam, build
			// 202612210324: the heartbeat faulted 4 ms after it was made, on its first tick,
			// "TypeError: Value contains a non-JSON undefined; expected strict JSON" — a heartbeat
			// never pinged once. The tool call answered normally, so the chat showed nothing wrong.
			const { tick } = task.state.checkpoint;
			const target = await runtime.conversation(runtime.conversationId, context);
			await runtime.commit(async (tx) => {
				const doc = await tx.doc(TimersDoc, runtime.conversationId);
				// Stopped (or replaced) while it slept: no ping.
				if (doc.heartbeat === undefined || doc.heartbeat.task !== taskText(runtime.taskId)) return DONE;
				if (target !== undefined)
					await target.admit(
						tx,
						wakeDraft(runtime.taskId, heartbeatText(heartbeat, tick, intervalSeconds, message), tick),
					);
				// THE RECORD IS WRITTEN FROM THIS TASK'S OWN INPUT, never rebuilt from the draft:
				// the values are the ones the heartbeat was made with (they cannot drift), and the
				// draft is read only for the one fact the task cannot know — whether it still owns
				// the record. MEASURED, in a real pinned Pi Roam (build 202612210324): writing the
				// record out of the draft's fields (`{ ...doc.heartbeat, tick }` and the same
				// field-by-field) faulted the task 4 ms after it was made — "TypeError: Value
				// contains a non-JSON undefined; expected strict JSON" — so a heartbeat never
				// pinged, once, and the four tools looked fine from the chat.
				const until = runtime.now() + intervalSeconds * 1000;
				doc.heartbeat = {
					id: heartbeat,
					intervalSeconds,
					message,
					tick,
					startedAt,
					nextAt: until,
					task: taskText(runtime.taskId),
				};
				return {
					status: "sleeping",
					until,
					checkpoint: { phase: "tick", tick: tick + 1 },
				};
			}, context);
			changed();
		},
	},
	abort: async (_task, runtime, context) => {
		await runtime.commit(async (tx) => {
			const doc = await tx.doc(TimersDoc, runtime.conversationId);
			if (doc.heartbeat?.task === taskText(runtime.taskId)) delete doc.heartbeat;
			return ABORTED;
		}, context);
		changed();
	},
});
