/** What a person sees and cancels, over the document the agent's tools write (tasks.ts). */
import type { Context } from "@earendil-works/pi-roam/v1";
import type { conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { changed } from "./changed.ts";
import { type ArmedHeartbeat, TimersDoc } from "./tasks.ts";
import { ALL_CANCELLED, heartbeatStopped, timerCancelled } from "./words.ts";

type Durable = Pick<OpenHarness["durable"], "snapshot" | "abortTask" | "commit">;
type Chat = ReturnType<typeof conversationId>;

/** When a heartbeat pings next. One that has run since before `nextAt` was kept: the next whole interval, as the CLI has it. */
function nextPing({ nextAt, startedAt, intervalSeconds }: ArmedHeartbeat, now: number): number {
	const interval = intervalSeconds * 1000;
	return nextAt ?? startedAt + (Math.floor((now - startedAt) / interval) + 1) * interval;
}

export async function listArmed(durable: Durable, chat: Chat, now: number, context: Context) {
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
