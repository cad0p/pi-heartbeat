/**
 * Sleep interceptor — catches `sleep` in bash commands and redirects to timer tool.
 *
 * Which sleeps are blocked, and what the agent reads then, is `sleepRefusal` in ../wait-limit.ts: Pi Roam says the
 * same (pc/sleep.ts).
 *
 * Disable entirely by setting env var: PI_SLEEP_INTERCEPTOR=0
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { longSleep, sleepRefusal } from "../wait-limit.js";

export function registerSleepInterceptor(pi: ExtensionAPI): void {
	if (process.env.PI_SLEEP_INTERCEPTOR === "0") return;

	pi.on("tool_call", async (event, ctx) => {
		if (!isToolCallEventType("bash", event)) return;
		const seconds = longSleep(event.input.command);
		if (seconds === undefined) return;
		return { block: true, reason: sleepRefusal(seconds, { cwd: ctx.cwd, model: ctx.model }) };
	});
}
