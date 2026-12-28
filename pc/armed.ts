/** What a person sees and cancels, over the document the agent's tools write (tasks.ts). */
import type { Context } from "@earendil-works/pi-roam/v1";
import type { conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type ArmedHeartbeat, TimersDoc } from "./tasks.ts";
import { ALL_CANCELLED, heartbeatStopped, timerCancelled } from "./words.ts";

type Durable = Pick<OpenHarness["durable"], "snapshot" | "abortTask" | "waitForTask">;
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
	const doc = await durable.snapshot(TimersDoc, chat, context);
	const { heartbeat } = doc ?? {};
	const timers = doc?.timers ?? {};
	const timer = Object.hasOwn(timers, id) ? timers[id] : undefined;
	/** The task takes its own record away as it ends (its `abort`). */
	const stop = async (task: string) => {
		const taskId = task as unknown as TaskId;
		await durable.abortTask(taskId, context);
		await durable.waitForTask(taskId, context);
	};
	switch (kind) {
		case "all":
			await Promise.all([...Object.values(timers), ...(heartbeat ? [heartbeat] : [])].map(({ task }) => stop(task)));
			return ALL_CANCELLED.text;
		case "heartbeat":
			if (heartbeat) await stop(heartbeat.task);
			return heartbeatStopped(heartbeat?.id).text;
		case "timer":
			if (timer) await stop(timer.task);
			return timerCancelled(id, timer !== undefined).text;
	}
}
