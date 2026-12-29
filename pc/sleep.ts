// A bash call that ends in a long sleep is refused, in the pi CLI's words: it would hold the chat, and a timer doesn't.
// It comes with the timers thing (worker.ts), as the timer tool does. A helper that may use bash but not the timer still
// gets the thing's hooks, so its sleep runs: the hint would name a tool it doesn't have.
import { hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { agentDir } from "./tools.ts";
import { longSleep, sleepRefusal } from "./wait-limit.ts";
import { waitPlace } from "./wait-place.ts";
import { TOOLS } from "./words.ts";

/** Built once: Pi Roam compares a part's hooks by identity. */
export const NO_LONG_SLEEP = [
	hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			const command = call.name === "bash" ? call.arguments.command : undefined;
			const seconds = typeof command === "string" ? longSleep(command) : undefined;
			if (seconds === undefined) return undefined;
			// With code mode on, the model is offered `codemode` alone and its scripts call the rest.
			const { tools, callable } = await api.agent(context);
			if (![...tools, ...callable].some((tool) => tool.name === TOOLS.timer)) return undefined;
			return { block: sleepRefusal(seconds, await waitPlace(api, context, agentDir)) };
		},
	}),
];
