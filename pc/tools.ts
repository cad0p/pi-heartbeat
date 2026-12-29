// The agent's tools (the pi CLI's pi-heartbeat, ported): timer, heartbeat, cancel_timer
// and list_timers, given by the timers thing the session's agents hold.
//
// DIRECT, so they keep these names: a tool behind code mode has to carry its kind's name
// (pc__timers__timers__set). A script calls them by the same names. Where another plugin has
// one of them already, Pi Roam leaves ours out and logs which plugin that is.
//
// EVERY WRITE IS ONE COMMIT: the conversation's document (what is armed) and the
// task that owns the sleep go in together, so list cannot say a timer is armed
// that has no task, and a cancel cannot leave a task behind.
//
// THE TOOL ANSWERS AT ONCE and the agent goes idle: the wake arrives later as its
// own turn, from the task (tasks.ts). That is the pi CLI's timer behaviour, and
// the one a parked call would break.
import { homedir } from "node:os";
import { join } from "node:path";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { type Context, described, int, invalid, obj, oneOf, opt, type Schema, str } from "@earendil-works/pi-roam/v1";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, type OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { cancelArmed } from "./armed.ts";
import { changed } from "./changed.ts";
import { type ArmedHeartbeat, HeartbeatTask, TimersDoc, TimersMadeDoc, TimerTask, taskText } from "./tasks.ts";
import { LONGEST_WAIT, waitRefusal } from "./wait-limit.ts";
import { waitPlace } from "./wait-place.ts";
import {
	CANCEL_TOOL,
	countedSoFar,
	HEARTBEAT_DEFAULT,
	HEARTBEAT_TEXT,
	heartbeatEnded,
	heartbeatStarted,
	heartbeatStatus,
	idRefusal,
	LIST_DESCRIPTION,
	listText,
	nameTaken,
	TIMER_TEXT,
	timerNumber,
	timerSet,
	TOOLS,
} from "./words.ts";

/** Where the open harness comes from (the session's worker's registry): a tool
 * needs it to read what is armed and to abort the task that owns a sleep. */
export type OpenTimers = () => OpenHarness | undefined;

/** Where Pi Roam's own unit binds the person's pi files. */
export const agentDir = join(homedir(), ".config", "pi");

/** The text a tool answers with. No tool here declares a structured output: a code mode script would then get that
 * object and never these words, and in the pi CLI it gets the words. */
function saying(text: string) {
	return { output: [{ type: "text" as const, text }] };
}

export function setTool(open: OpenTimers) {
	return defineTool({
		name: TOOLS.timer,
		direct: true,
		description: TIMER_TEXT.description(LONGEST_WAIT),
		parameters: obj({
			seconds: described(int({ min: 1 }), TIMER_TEXT.seconds),
			message: described(str({ min: 1 }), TIMER_TEXT.message),
			id: opt(described(str({ min: 1 }), TIMER_TEXT.id)),
		}),
		execute: async ({ seconds, message, id }, api, context) => {
			const refusal = waitRefusal("timer", seconds, await waitPlace(api, context, agentDir));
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
					throw invalid("args", nameTaken(timer));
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
			return saying(timerSet(made.timer, seconds, message));
		},
	});
}

export function cancelTool(open: OpenTimers) {
	return defineTool({
		name: CANCEL_TOOL.name,
		direct: true,
		description: CANCEL_TOOL.description,
		parameters: obj({ id: described(str({ min: 1 }), CANCEL_TOOL.id) }),
		execute: async ({ id }, api, context) => {
			const harness = open();
			if (harness === undefined) throw invalid("args", "this chat's worker is not open: nothing is armed to cancel");
			return saying(await cancelArmed(harness.durable, api.conversationId, { kind: "timer", id }, context));
		},
	});
}

export function listTool(open: OpenTimers) {
	return defineTool({
		name: TOOLS.list,
		direct: true,
		description: LIST_DESCRIPTION,
		parameters: obj({}),
		replay: "safe",
		execute: async (_args, api, context) => {
			const harness = open();
			const now =
				harness === undefined ? undefined : await harness.durable.snapshot(TimersDoc, api.conversationId, context);
			const timers = Object.entries(now?.timers ?? {}).map(([id, armed]) => ({ id, dueAt: armed.dueAt, message: armed.message }));
			return saying(listText(timers, now?.heartbeat, api.now()));
		},
	});
}

export function heartbeatTool(open: OpenTimers) {
	return defineTool({
		name: TOOLS.heartbeat,
		direct: true,
		description: HEARTBEAT_TEXT.description(LONGEST_WAIT),
		parameters: obj({
			action: oneOf("start", "stop", "status"),
			interval_seconds: opt(described(int({ min: 1 }), HEARTBEAT_TEXT.interval)),
			message: opt(described(str({ min: 1 }), HEARTBEAT_TEXT.message)),
		}),
		execute: async ({ action, interval_seconds, message }, api, context) => {
			const harness = open();
			if (harness === undefined) throw invalid("args", "this chat's worker is not open: no heartbeat can run");
			const armedNow = await harness.durable.snapshot(TimersDoc, api.conversationId, context);
			const running = armedNow?.heartbeat;
			if (action === "status") return saying(heartbeatStatus(running, Object.keys(armedNow?.timers ?? {})));
			if (action === "stop") {
				if (running === undefined) return saying(heartbeatEnded(undefined));
				await harness.durable.abortTask(running.task as unknown as TaskId, context);
				await api.commit(async (tx) => {
					const doc = await tx.doc(TimersDoc, api.conversationId);
					delete doc.heartbeat;
				}, context);
				changed();
				return saying(heartbeatEnded(running));
			}
			const intervalSeconds = interval_seconds ?? HEARTBEAT_DEFAULT.seconds;
			if (intervalSeconds < 10) throw invalid("args", "a heartbeat's interval is at least 10 s");
			const refusal = waitRefusal("heartbeat", intervalSeconds, await waitPlace(api, context, agentDir));
			if (refusal !== undefined) throw invalid("args", refusal);
			const words = message ?? HEARTBEAT_DEFAULT.message;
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
			return saying(heartbeatStarted({ id: made.id, intervalSeconds, message: words }));
		},
	});
}
