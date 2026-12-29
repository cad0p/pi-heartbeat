/**
 * Timer tool — one-shot non-blocking "wake me up in N seconds".
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { TIMER_ID_MAX_LENGTH, TIMER_ID_PATTERN, type TimerManager } from "../timer-manager.js";
import { LONGEST_WAIT, waitRefusal } from "../wait-limit.js";
import { TIMER_TEXT, timerSet, TOOLS } from "../words.js";

export function registerTimerTool(pi: ExtensionAPI, manager: TimerManager): void {
	pi.registerTool({
		name: TOOLS.timer,
		label: "Timer",
		description: TIMER_TEXT.description(LONGEST_WAIT),
		parameters: Type.Object({
			seconds: Type.Number({
				description: TIMER_TEXT.seconds,
				minimum: 1,
			}),
			message: Type.String({ description: TIMER_TEXT.message }),
			id: Type.Optional(
				Type.String({
					description: TIMER_TEXT.id,
					maxLength: TIMER_ID_MAX_LENGTH,
					pattern: TIMER_ID_PATTERN,
				}),
			),
		}),

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const refusal = waitRefusal("timer", params.seconds, { cwd: ctx.cwd, model: ctx.model });
			if (refusal !== undefined) {
				throw new Error(refusal);
			}
			const timerId = manager.setTimer(params.seconds, params.message, params.id);

			return {
				content: [{ type: "text" as const, text: timerSet(timerId, params.seconds, params.message) }],
				details: { timerId, seconds: params.seconds },
			};
		},
	});
}
