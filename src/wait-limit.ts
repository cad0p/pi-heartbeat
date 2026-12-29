/**
 * The longest wait a new timer or heartbeat may ask for, in the pi CLI, in Pi Roam and in bb (`pc/`).
 *
 * `maxBackgroundWait` from @cad0p/pi-background-work is the line between background work, which a
 * session waits on, and scheduled work, which comes from outside. Timers and heartbeats are
 * background work, so neither may outlast it. The package works it out from how long the model's
 * provider keeps the prompt cache; for a model without a known lifetime it reads `background-work.json`.
 * It does so on every call, so an edit or another model applies without a restart. It never throws and
 * falls back to its own default when the file is missing, unreadable or invalid, so a broken policy is
 * that default, never "no limit".
 *
 * scripts/pack-pc.sh takes this file as it is: it may import nothing else.
 */

import { type PromptCacheModel, promptCacheLifetime, readBackgroundWorkPolicy } from "@cad0p/pi-background-work/policy";

/** Where the limit is read, and for which model. */
export interface WaitPlace {
	cwd: string;
	/** Where the person's pi files are, when no project's count; the CLI leaves it out. */
	agentDir?: string;
	/** The model the session runs on. `id` is there for a pi whose own type knows no `promptCache` yet. */
	model?: PromptCacheModel & { id?: string };
}

/** Named in the refusal so the user can find the setting. The CLI reads it in two places, the apps in one. */
function settingOf({ agentDir }: WaitPlace): string {
	return agentDir === undefined
		? "`maxBackgroundWait` in `background-work.json` (the project's `.pi/` or the agent directory)"
		: `\`maxBackgroundWait\` in \`${agentDir}/background-work.json\``;
}

/** What the limit is where the model's prompt cache sets it. */
const CACHE = "the longest wait that keeps this model's prompt cache";

/** The limit in a tool's own description, where neither the model nor the files are known. */
export const LONGEST_WAIT =
	"what keeps the model's prompt cache, 30 minutes for most models " +
	"(`maxBackgroundWait` in background-work.json for a model whose cache lifetime is unknown)";

/**
 * Node clamps a `setTimeout` delay of `2 ** 31` ms or more: it logs a `TimeoutOverflowWarning` and
 * fires the callback after 1 ms, so a longer delay is not a wait at all. Seconds, because the tools
 * take seconds; about 24.8 days.
 */
const NODE_TIMER_MAX_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

/** The cap here: what is asked for, the limit a wait is held to, and which bound sets it. */
export interface WaitCap {
	/** The policy's wait, in seconds; above Node's limit when the setting asks for more. */
	requested: number;
	/** The cap in seconds: the policy's wait, or Node's timer limit when that is lower. */
	limit: number;
	/** What caps a wait here: the model's prompt cache, the setting, or Node's timer limit. */
	bound: "cache" | "setting" | "node";
	/** The setting's name and place, for the refusal. */
	setting: string;
}

/** The cap here, from one read of the policy, which states it in minutes. */
export function waitCap(place: WaitPlace): WaitCap {
	const requested = readBackgroundWorkPolicy(place).policy.maxBackgroundWait * 60;
	const limit = Math.min(requested, NODE_TIMER_MAX_SECONDS);
	const known = promptCacheLifetime(place.model) !== undefined;
	return { requested, limit, bound: known ? "cache" : limit < requested ? "node" : "setting", setting: settingOf(place) };
}

/**
 * The cap in the unit it is configured in, so a refusal reads the way the setting does. Rounded to
 * hundredths: a fractional value in the file (0.5) would otherwise print float noise after the round
 * trip through seconds.
 */
export function describeWait(limitSeconds: number): string {
	const minutes = Math.round((limitSeconds / 60) * 100) / 100;
	return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/**
 * The cap, named with the bound that sets it. Only the setting's own branch may name the setting as what
 * to change: where the cache or the runtime binds, raising it changes nothing.
 */
export function describeCap({ requested, limit, bound, setting }: WaitCap): string {
	if (bound === "node") {
		return (
			`${NODE_TIMER_MAX_SECONDS}s, the longest delay Node's timers accept — a longer one fires after 1 ms instead. ` +
			`${setting} is ${describeWait(requested)} here, above that runtime limit, so Node's timer limit is what ` +
			`binds, not the setting, and raising it will not help`
		);
	}
	return `${bound === "cache" ? CACHE : setting}, which is ${describeWait(limit)} here`;
}

/** Why a wait is refused, or undefined when it is accepted. A wait equal to the cap is accepted. */
export function waitRefusal(kind: "timer" | "heartbeat", seconds: number, place: WaitPlace): string | undefined {
	const cap = waitCap(place);
	if (seconds <= cap.limit) return undefined;
	const subject = kind === "timer" ? "A timer" : "A heartbeat interval";
	const raise = cap.bound === "setting" ? "; raise the setting to wait longer" : "";
	const advice = cap.bound === "node" ? "" : ` Waits of ${describeWait(cap.limit)} or less are accepted${raise}.`;
	return (
		`Refused: ${seconds}s is longer than ${describeCap(cap)}. ` +
		`${subject} is background work, so it may not outlast that limit.${advice}`
	);
}
