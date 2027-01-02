/** What a person sees and cancels, over the document the agent's tools write (tasks.ts). */
import type { Context } from "@earendil-works/pi-roam/v1";
import type { conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { changed } from "./changed.ts";
import { type ArmedHeartbeat, TimersDoc } from "./tasks.ts";
import { ALL_CANCELLED, heartbeatStopped, timerCancelled } from "./words.ts";

type Durable = Pick<OpenHarness["durable"], "snapshot" | "abortTask" | "commit" | "conversation">;
type Chat = ReturnType<typeof conversationId>;

/**
 * Whether `chat` is a conversation of this chat at all.
 *
 * The page names the conversation it is in and the worker answers for it, so the worker is where it is checked: a
 * person is admitted by his ticks on the chat's agent thing (worker.ts, admitBySessionAccess) and nothing else of his
 * is known, so the reach must come from what this worker can see. It sees exactly one chat: Pi Roam opens Durable on
 * the session's own store and runs one worker per session (harness/runtime.ts, docs/harness.md), so the conversations
 * of other chats are not in it, and a number minted there names this chat's own conversation of that number or
 * nothing. What a guest of a shared chat may reach is therefore the chat's own conversations (its main one, its
 * branches, its subagents' — all in the tree he is already shown), and never another chat's, whatever he sends.
 *
 * A key that names nothing here gets what a conversation with nothing armed gets: the same empty answer, the same
 * sentence, never an error and never a hint that the number was real somewhere else.
 */
async function ofThisChat(durable: Durable, chat: Chat, context: Context): Promise<boolean> {
	return (await durable.conversation(chat, context)) !== undefined;
}

/** When a heartbeat pings next. One that has run since before `nextAt` was kept: the next whole interval, as the CLI has it. */
function nextPing({ nextAt, startedAt, intervalSeconds }: ArmedHeartbeat, now: number): number {
	const interval = intervalSeconds * 1000;
	return nextAt ?? startedAt + (Math.floor((now - startedAt) / interval) + 1) * interval;
}

export async function listArmed(durable: Durable, chat: Chat, now: number, context: Context) {
	if (!(await ofThisChat(durable, chat, context))) return { now, timers: [] };
	const doc = await durable.snapshot(TimersDoc, chat, context);
	const { heartbeat } = doc ?? {};
	return {
		now,
		timers: Object.entries(doc?.timers ?? {}).map(([id, { dueAt, message }]) => ({ id, dueAt, message })),
		...(heartbeat && {
			heartbeat: {
				id: heartbeat.id,
				intervalSeconds: heartbeat.intervalSeconds,
				message: heartbeat.message,
				tick: heartbeat.tick,
				nextAt: nextPing(heartbeat, now),
			},
		}),
	};
}

export async function cancelArmed(
	durable: Durable,
	chat: Chat,
	{ kind, id }: { readonly kind: "timer" | "heartbeat" | "all"; readonly id: string },
	context: Context,
): Promise<string> {
	// Two facts, one answer: a conversation that is not this chat's, and one of this chat's with nothing armed in it,
	// are both "nothing was cancelled" — the person is never told which kind of nothing he found.
	if (!(await ofThisChat(durable, chat, context))) return answer(kind, id, undefined, false);
	if ((await durable.snapshot(TimersDoc, chat, context)) === undefined) return answer(kind, id, undefined, false);
	// The record goes first: without it a task that still wakes says nothing, and one that ended badly leaves none behind.
	const { tasks, heartbeat, found } = await durable.commit(async (tx) => {
		const doc = await tx.doc(TimersDoc, chat);
		const tasks: string[] = [];
		const stopped = kind === "timer" ? undefined : doc.heartbeat;
		const heartbeat = stopped?.id;
		if (stopped !== undefined) {
			tasks.push(stopped.task);
			delete doc.heartbeat;
		}
		const ids = kind === "all" ? Object.keys(doc.timers) : kind === "timer" && Object.hasOwn(doc.timers, id) ? [id] : [];
		for (const each of ids) {
			tasks.push(doc.timers[each].task);
			delete doc.timers[each];
		}
		return { tasks, heartbeat, found: ids.length > 0 };
	}, context);
	changed();
	await Promise.allSettled(tasks.map((task) => durable.abortTask(task as unknown as TaskId, context)));
	return answer(kind, id, heartbeat, found);
}

function answer(kind: "timer" | "heartbeat" | "all", id: string, heartbeat: number | undefined, found: boolean): string {
	switch (kind) {
		case "all":
			return ALL_CANCELLED.text;
		case "heartbeat":
			return heartbeatStopped(heartbeat).text;
		case "timer":
			return timerCancelled(id, found).text;
	}
}
