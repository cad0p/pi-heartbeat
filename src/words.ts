/**
 * What a timer and a heartbeat say, wherever they run: the pi CLI (this package's extension), and Pi Roam
 * and bb (`pc/`). One source, so the same timer reads the same in all three.
 *
 * No imports: this file also runs in a browser, in a Durable task and in a folder without node_modules.
 */

/** What the tools are called, beside `CANCEL_TOOL`. The CLI has no list: the footer shows a person what is armed. */
export const TOOLS = { timer: "timer", heartbeat: "heartbeat", list: "list_timers" } as const;

/** What an agent reads about the timer tool. `longest` is the longest wait, in words. */
export const TIMER_TEXT = {
	description: (longest: string) =>
		"Set a non-blocking timer. Returns immediately — you go idle and the user can chat. " +
		"When the timer fires, you get woken up with the message. " +
		"Use this instead of `sleep` when you need to wait for something " +
		"(build completion, deployment, polling intervals, etc.). " +
		"You can set multiple timers simultaneously. " +
		`A timer may not wait longer than ${longest}.`,
	seconds: "Delay in seconds before waking up",
	message:
		"Context message delivered when timer fires. Include what you were waiting for " +
		"and what to do next, e.g. 'Check if build #42 finished — run `gh run view 42`'",
	id: "Optional timer ID for cancellation. Auto-generated if omitted. Refused while a timer with this ID is armed.",
} as const;

/** What an agent reads about the heartbeat tool. */
export const HEARTBEAT_TEXT = {
	description: (longest: string) =>
		"Start or stop a periodic heartbeat. When running, you get woken up every N seconds " +
		"with a status check message. Use for long-running monitoring " +
		"(deployment progress, CI pipeline, server health, process supervision). " +
		"Only one heartbeat can be active at a time. Starting a new one stops the previous. " +
		"Stop the heartbeat when the work you are monitoring is done; while it runs, your session counts as having pending background work. " +
		`An interval may not be longer than ${longest}.`,
	interval: "Interval between heartbeats in seconds (default: 60, min: 10)",
	message: "Context for each heartbeat ping, e.g. 'Check deployment status on staging'",
} as const;

/** What an agent reads about list_timers, which Pi Roam and bb have. */
export const LIST_DESCRIPTION =
	"Lists what is armed in this chat: every timer with its id and how long until it fires, and the heartbeat " +
	"if one runs, with its interval and how many ticks it has made.";

/** A heartbeat's interval and message when the agent gives none. */
export const HEARTBEAT_DEFAULT = { seconds: 60, message: "Periodic status check" } as const;

/** What the timer tool answers. */
export function timerSet(id: string, seconds: number, message: string): string {
	return (
		`Timer [${id}] set for ${seconds}s. You will be woken up with: "${message}". ` +
		"Finish your response — the user can chat freely while waiting."
	);
}

/** A heartbeat as its tool speaks of it. */
export interface Heartbeat {
	readonly id: number;
	readonly intervalSeconds: number;
	readonly tick: number;
	readonly message: string;
}

/** What the heartbeat tool answers to `start`. */
export function heartbeatStarted({ id, intervalSeconds, message }: Omit<Heartbeat, "tick">): string {
	return (
		`Heartbeat #${id} started — pinging every ${intervalSeconds}s. Message: "${message}". ` +
		'Use heartbeat(action: "stop") to cancel. Finish your response — the user can chat freely.'
	);
}

/** What it answers to `status`: without a heartbeat, the names of the armed timers. */
export function heartbeatStatus(running: Heartbeat | undefined, timers: readonly string[]): string {
	return running === undefined
		? `No heartbeat active. Active timers: ${timers.length ? timers.join(", ") : "none"}.`
		: `Heartbeat #${running.id} active — every ${running.intervalSeconds}s, ${running.tick} ticks so far. Message: "${running.message}"`;
}

/** What it answers to `stop`. */
export function heartbeatEnded(running: Pick<Heartbeat, "id" | "tick"> | undefined): string {
	return running === undefined ? "No heartbeat was running." : `Heartbeat #${running.id} stopped after ${running.tick} ticks.`;
}

/** What list_timers answers. */
export function listText(
	timers: readonly { readonly id: string; readonly dueAt: number; readonly message: string }[],
	heartbeat: Heartbeat | undefined,
	nowMs: number,
): string {
	const lines = timers.map(({ id, dueAt, message }) => `Timer [${id}] fires ${fromNow(dueAt - nowMs)}, saying: ${message}`);
	if (lines.length === 0) lines.push("No timer is armed here.");
	lines.push(
		heartbeat === undefined
			? "No heartbeat is running here."
			: `Heartbeat #${heartbeat.id} every ${heartbeat.intervalSeconds}s, ${heartbeat.tick} ticks so far, saying: ${heartbeat.message}`,
	);
	return lines.join("\n");
}

/** "in 42s", "in 3 min". */
function fromNow(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	return seconds < 90 ? `in ${seconds}s` : `in ${Math.round(seconds / 60)} min`;
}

/** Longest name for a timer in Pi Roam and bb, in UTF-16 units. The CLI's tool has its limit in its schema. */
const ID_MAX = 200;

/** Why Pi Roam and bb refuse a timer's name, or undefined: the names the CLI's schema takes, in words. */
export function idRefusal(id: string): string | undefined {
	if (id.length > ID_MAX) return `Refused: the id is ${id.length} UTF-16 units long; at most ${ID_MAX} are allowed.`;
	const control = [...id].some((char) => char < " " || char === "\x7f");
	return id === "" || id.trim() !== id || control
		? "Refused: an id may not be empty, start or end with a space, or hold a control character."
		: undefined;
}

/** A timer's wake. */
export function timerText(id: string, seconds: number, message: string): string {
	return `⏰ Timer [${id}] fired (after ${seconds}s): ${message}`;
}

/** A heartbeat's ping. */
export function heartbeatText(id: number, tick: number, intervalSeconds: number, message: string): string {
	return `💓 Heartbeat #${id} tick ${tick} (every ${intervalSeconds}s): ${message}`;
}

/** Below this a wake is on time: a resume after a restart is never this short. */
export const LATE_AFTER_SECONDS = 5;

/** The number in the name a timer gets when nobody names it: `timer-7` -> 7; any other name, or one too long to count on from, -> 0. */
export function timerNumber(id: string): number {
	const match = /^timer-(\d{1,15})$/.exec(id);
	return match === null ? 0 : Number(match[1]);
}

/**
 * The highest `timer-N` a chat of Pi Roam or bb has had. `kept` is the number it kept. Undefined where names from
 * before may not be in it: those chats gave the lowest free number each time, so such names are far below 100.
 */
export function countedSoFar(kept: number | undefined, armed: readonly string[]): number {
	return Math.max(kept ?? 100, ...armed.map(timerNumber));
}

/** Why a name is refused while a timer with it is armed: two waits under one name, and the first would vanish unsaid. */
export function nameTaken(id: string): string {
	return `a timer [${id}] is armed here already: cancel it first, or give another id`;
}

/** The agent's own cancel. Its answer is /cancel-timer's: `timerCancelled`. */
export const CANCEL_TOOL = {
	name: "cancel_timer",
	description:
		"Cancels one armed timer by its id, so it never wakes you. Cancel it first to set it anew under the same id. " +
		"A timer that already fired, or was cancelled, is not an error.",
	id: "The timer's id, as the timer tool's answer gave it.",
} as const;

/** What bb adds to a wake that came due while the slice was not running. Empty when it is on time. */
export function lateNote(lateSeconds: number): string {
	const seconds = Math.max(0, Math.round(lateSeconds));
	if (seconds < LATE_AFTER_SECONDS) return "";
	if (seconds < 60) return ` (late: it came due ${seconds}s ago, while the slice was not running)`;
	return ` (late: it came due ${Math.round(seconds / 60)} min ago, while the slice was not running)`;
}

/** What is armed in one chat, as the footer line says it. */
export interface Armed {
	/** When the heartbeat pings next (ms); absent when none runs. */
	readonly heartbeat?: number;
	readonly timers: readonly { readonly id: string; readonly dueAt: number }[];
	/** Queued wakes no timer or heartbeat accounts for. */
	readonly wakes?: number;
}

/** Longest segment, in graphemes, the footer keeps, the ellipsis included. Mirrors @cad0p/pi-background-work's cap. */
const MAX_SEGMENT = 48;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemesOf(text: string): string[] {
	return [...segmenter.segment(text)].map((entry) => entry.segment);
}

/** Time left until `deadlineMs` as `M:SS`; `0:00` once it has passed, and for a corrupt timestamp. */
export function remaining(deadlineMs: number, nowMs: number): string {
	if (!Number.isFinite(deadlineMs)) {
		return "0:00";
	}
	const seconds = Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The timers part, keeping whole entries within the segment limit; an ellipsis marks the ones
 * dropped, so the count always survives a cut.
 */
function timerPart(tokens: string[], used: number, budget: number): string {
	if (tokens.length === 1) {
		const token = tokens[0];
		if (used + graphemesOf(token).length <= budget) {
			return token;
		}
		// One timer whose id alone fills the segment: keep the clock, cut the name. Returning the
		// whole token would push the wake out and leave a dangling separator once the cap cuts.
		const cut = token.lastIndexOf(" ");
		const clock = token.slice(cut + 1);
		const id = token.slice(0, cut);
		const room = Math.max(1, budget - used - graphemesOf(clock).length - 2);
		return `${graphemesOf(id).slice(0, room).join("").trimEnd()}… ${clock}`;
	}
	const head = `${tokens.length} timers: `;
	const kept: string[] = [];
	for (const token of tokens) {
		const candidate = `${head}${[...kept, token].join(", ")}`;
		// The "…" a cut appends is part of the segment: a list landing exactly on the budget
		// would otherwise exceed it and be cut a second time, taking the wake with it.
		const ellipsis = kept.length + 1 < tokens.length ? 1 : 0;
		if (used + graphemesOf(candidate).length + ellipsis > budget) {
			break;
		}
		kept.push(token);
	}
	return kept.length === tokens.length ? `${head}${kept.join(", ")}` : `${head}${kept.join(", ")}…`;
}

/**
 * What is armed as the footer segment: `timer-1 0:42`, `2 timers: timer-1 0:42, timer-2 1:05`,
 * `heartbeat 4:30 · 2 timers: …`. `null` when nothing is.
 */
export function describeArmed(armed: Armed, nowMs: number): string | null {
	const wakes = armed.wakes ?? 0;
	const wakeText = wakes === 0 ? undefined : wakes === 1 ? "wake queued" : `${wakes} wakes queued`;
	const parts: string[] = [];
	if (armed.heartbeat !== undefined) {
		parts.push(`heartbeat ${remaining(armed.heartbeat, nowMs)}`);
	}
	const tokens = armed.timers.map(({ id, dueAt }) => `${id} ${remaining(dueAt, nowMs)}`);
	if (tokens.length > 0) {
		// The separator counts too when a heartbeat already leads the segment, and the timers may not
		// spend the room the wake text needs: without the reservation the cap cuts the wake away and
		// leaves a second ellipsis in the timers' own.
		const used = graphemesOf(parts.join(" · ")).length + (parts.length > 0 ? 3 : 0);
		const reserved = wakeText === undefined ? 0 : graphemesOf(wakeText).length + 3;
		parts.push(timerPart(tokens, used, MAX_SEGMENT - reserved));
	}
	if (wakeText !== undefined) {
		parts.push(wakeText);
	}
	return parts.length === 0 ? null : parts.join(" · ");
}

/** /cancel-timer, the command a person types. */
export const CANCEL_COMMAND = {
	name: "cancel-timer",
	description: "Cancel a timer by ID, 'heartbeat' to stop the heartbeat, or 'all' for everything",
} as const;

/** What a person asked /cancel-timer for: with no words, what is armed. */
export type CancelTarget =
	| { readonly kind: "list" }
	| { readonly kind: "all" }
	| { readonly kind: "heartbeat" }
	| { readonly kind: "timer"; readonly id: string };

export function cancelTarget(args: string): CancelTarget {
	const target = args.trim();
	if (target === "") return { kind: "list" };
	if (target === "all" || target === "heartbeat") return { kind: target };
	return { kind: "timer", id: target };
}

/** How often a heartbeat runs and how often it has, for a person: `every 4:30, ran 3 times`. */
export function heartbeatLine({ intervalSeconds, tick }: { intervalSeconds: number; tick: number }): string {
	const ran = tick === 0 ? "hasn't run yet" : tick === 1 ? "ran once" : `ran ${tick} times`;
	return `every ${remaining(intervalSeconds * 1000, 0)}, ${ran}`;
}

export function armedLine(
	timers: readonly string[],
	heartbeat: { intervalSeconds: number; tick: number } | undefined,
): string {
	const pings = heartbeat === undefined ? "No heartbeat" : `Heartbeat: ${heartbeatLine(heartbeat)}`;
	return `Timers: ${timers.length ? timers.join(", ") : "none"}. ${pings}`;
}

/** What /cancel-timer answers. */
export interface Answer {
	readonly text: string;
	readonly level: "info" | "warning";
}

export const ALL_CANCELLED: Answer = { text: "All timers and heartbeats cancelled.", level: "info" };

/** `id` is the heartbeat that stopped, if one ran. */
export function heartbeatStopped(id: number | undefined): Answer {
	return id === undefined
		? { text: "No heartbeat was running.", level: "warning" }
		: { text: `Heartbeat #${id} stopped.`, level: "info" };
}

export function timerCancelled(id: string, found: boolean): Answer {
	return found
		? { text: `Timer [${id}] cancelled.`, level: "info" }
		: { text: `No timer with ID [${id}] found.`, level: "warning" };
}
