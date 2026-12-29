/**
 * Heartbeat tool — periodic non-blocking "ping me every N seconds".
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import type { TimerManager } from "../timer-manager.js";
import { LONGEST_WAIT, waitRefusal } from "../wait-limit.js";
import { HEARTBEAT_DEFAULT, HEARTBEAT_TEXT, heartbeatEnded, heartbeatStarted, heartbeatStatus, TOOLS } from "../words.js";

export function registerHeartbeatTool(pi: ExtensionAPI, manager: TimerManager): void {
	pi.registerTool({
		name: TOOLS.heartbeat,
		label: "Heartbeat",
		description: HEARTBEAT_TEXT.description(LONGEST_WAIT),
		parameters: Type.Object({
			action: Type.Union([Type.Literal("start"), Type.Literal("stop"), Type.Literal("status")]),
			interval_seconds: Type.Optional(
				Type.Number({
					description: HEARTBEAT_TEXT.interval,
					minimum: 10,
				}),
			),
			message: Type.Optional(Type.String({ description: HEARTBEAT_TEXT.message })),
		}),

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (params.action === "status") {
				const state = manager.getHeartbeatState();
				const timers = manager.getActiveTimerIds();
				return {
					content: [{ type: "text" as const, text: heartbeatStatus(state, timers) }],
					details: state ? { active: true, ...state } : { active: false, timers },
				};
			}

			if (params.action === "stop") {
				const stopped = manager.stopHeartbeat();
				return {
					content: [{ type: "text" as const, text: heartbeatEnded(stopped) }],
					details: stopped ? { stopped: true, ...stopped } : { stopped: false },
				};
			}

		// action === "start"
			const intervalSec = params.interval_seconds ?? HEARTBEAT_DEFAULT.seconds;
			const refusal = waitRefusal("heartbeat", intervalSec, { cwd: ctx.cwd, model: ctx.model });
			if (refusal !== undefined) {
				throw new Error(refusal);
			}
			const msg = params.message ?? HEARTBEAT_DEFAULT.message;
			const state = manager.startHeartbeat(intervalSec, msg);

			return {
				content: [
					{ type: "text" as const, text: heartbeatStarted({ id: state.id, intervalSeconds: intervalSec, message: msg }) },
				],
				details: { heartbeatId: state.id, intervalSeconds: intervalSec },
			};
		},
	});
}
