/**
 * /cancel-timer command — list or cancel timers and heartbeats.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TimerManager } from "../timer-manager.js";
import {
	ALL_CANCELLED,
	type Answer,
	armedLine,
	CANCEL_COMMAND,
	cancelTarget,
	heartbeatStopped,
	timerCancelled,
} from "../words.js";

function answer(manager: TimerManager, args: string): Answer {
	const target = cancelTarget(args);
	switch (target.kind) {
		case "list":
			return { text: armedLine(manager.getActiveTimerIds(), manager.getHeartbeatState() ?? undefined), level: "info" };
		case "all":
			manager.clearAll();
			return ALL_CANCELLED;
		case "heartbeat":
			return heartbeatStopped(manager.stopHeartbeat()?.id);
		case "timer":
			return timerCancelled(target.id, manager.cancelTimer(target.id));
	}
}

export function registerCancelCommand(pi: ExtensionAPI, manager: TimerManager): void {
	pi.registerCommand(CANCEL_COMMAND.name, {
		description: CANCEL_COMMAND.description,
		handler: async (args, ctx) => {
			const { text, level } = answer(manager, args);
			ctx.ui.notify(text, level);
		},
	});
}
