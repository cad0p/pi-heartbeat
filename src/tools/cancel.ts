/**
 * Cancel tool — an agent takes back a timer it set, or frees its name to set it anew. The person has /cancel-timer.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import type { TimerManager } from "../timer-manager.js";
import { CANCEL_TOOL, timerCancelled } from "../words.js";

export function registerCancelTool(pi: ExtensionAPI, manager: TimerManager): void {
	pi.registerTool({
		name: CANCEL_TOOL.name,
		label: "Cancel timer",
		description: CANCEL_TOOL.description,
		parameters: Type.Object({ id: Type.String({ description: CANCEL_TOOL.id, minLength: 1 }) }),

		async execute(_toolCallId, { id }) {
			const cancelled = manager.cancelTimer(id);
			return {
				content: [{ type: "text" as const, text: timerCancelled(id, cancelled).text }],
				details: { timerId: id, cancelled },
			};
		},
	});
}
