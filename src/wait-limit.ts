/**
 * The longest wait a new timer or heartbeat may ask for, in the pi CLI, in Pi Roam and in bb (`pc/`), and the `sleep`
 * a timer takes the place of, in the first two.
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
	/** The text of a file, or null when there is none: from an app that has the project's own file from elsewhere. */
	readFile?: (path: string) => string | null;
}

/** Named in the refusal so the user can find the setting. An app reads the project's file only when it brings a reader. */
function settingOf({ agentDir, readFile }: WaitPlace): string {
	return agentDir === undefined || readFile !== undefined
		? `\`maxBackgroundWait\` in \`background-work.json\` (the project's \`.pi/\` or ${agentDir === undefined ? "the agent directory" : `\`${agentDir}\``})`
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

/** Threshold in seconds — sleeps above this get blocked */
const SLEEP_THRESHOLD = 5;

/** Matches a segment that is SOLELY a sleep call (no operators). */
const SOLE_SLEEP_PATTERN = /^\s*sleep\s+(\d+(?:\.\d+)?)\s*([smh]?)\s*$/;

/**
 * Parse sleep duration from a SINGLE command segment (no operators).
 * Segment must be SOLELY a sleep command (whitespace OK).
 * Pattern: /^\s*sleep\s+(\d+(?:\.\d+)?)\s*([smh]?)\s*$/
 * Returns null if not a sole sleep.
 */
export function segmentSleepSeconds(segment: string): number | null {
	const match = SOLE_SLEEP_PATTERN.exec(segment);
	if (!match) return null;

	const value = parseFloat(match[1]);
	const unit = match[2] || "s";

	if (unit === "m") return value * 60;
	if (unit === "h") return value * 3600;
	return value;
}

/**
 * Returns sleep duration if the command's LAST segment is a sleep call.
 * Splits on &&, ||, |, ; (simple split, best-effort, no quote handling).
 * Trims and filters empty segments. Checks the last one.
 * Returns null if sleep is not the trailing command (or no sleep).
 */
export function getTrailingSleepSeconds(command: string): number | null {
	const segments = command
		.split(/&&|\|\||[|;]/)
		.map((s) => s.trim())
		.filter((s) => s.length > 0);

	if (segments.length === 0) return null;

	const last = segments[segments.length - 1];
	return segmentSleepSeconds(last);
}

/**
 * The seconds of a sleep that would block the chat, or undefined for a command that may run. Only a sleep that is the
 * LAST (or only) command counts: a leading `sleep 60 && curl something` is fine, a trailing `build && sleep 60` is not.
 * Short ones (≤5s) are fine too: they're typically "wait for server to boot".
 */
export function longSleep(command: string): number | undefined {
	const seconds = getTrailingSleepSeconds(command);
	return seconds === null || seconds <= SLEEP_THRESHOLD ? undefined : seconds;
}

/** What an agent reads instead of `longSleep`'s sleep: the timer to set, or that no timer that long would be accepted either. */
export function sleepRefusal(sleepSeconds: number, place: WaitPlace): string {
	const header = `Blocked: \`sleep ${sleepSeconds}s\` blocks the chat — the user can't interact while waiting.`;
	const footer = `Short sleeps (≤${SLEEP_THRESHOLD}s) are still allowed for things like waiting for a server to boot.`;
	const cap = waitCap(place);

	if (sleepSeconds > cap.limit) {
		// Raising the setting helps only where the setting is what caps the wait.
		const raise = cap.bound === "setting" ? ", or raise the setting if the long wait is intended" : "";
		return (
			`${header}\n\n` +
			`That wait is longer than ${describeCap(cap)}. The \`timer\` and \`heartbeat\` tools would refuse it too, ` +
			`so split it into waits of ${describeWait(cap.limit)} or less${raise}.\n\n` +
			footer
		);
	}

	// A timer at the sleep's length, never longer than the cap, so the suggestion is one the tool accepts.
	const suggestion = Math.min(Math.ceil(sleepSeconds), cap.limit);
	return (
		`${header}\n\n` +
		`Use the \`timer\` tool instead:\n` +
		`  timer(seconds: ${suggestion}, message: "describe what you're waiting for and what to check")\n\n` +
		`The timer returns immediately (non-blocking), then wakes you up after ${suggestion}s.\n` +
		`For periodic checks, use \`heartbeat(action: "start", interval_seconds: ${Math.min(suggestion, 60)})\`.\n\n` +
		footer
	);
}
