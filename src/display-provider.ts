/**
 * Display provider: says what this package's background-work items mean in the
 * @cad0p/pi-background-work footer, instead of a bare item count.
 */

import {
	type BackgroundWorkItem,
	type DescribeContext,
	listBackgroundWorkDisplayProviders,
	registerBackgroundWorkDisplayProvider,
} from "@cad0p/pi-background-work";
import { registry, type SessionEntry } from "./timer-manager.js";
import { describeArmed } from "./words.js";

const PROVIDER_NAME = "pi-heartbeat";
const TIMER_PREFIX = "timer:";
const HEARTBEAT_PREFIX = "heartbeat:";
const PENDING_PREFIX = "pending:";

/** When a timer is due; one that fired already is due now while its wake waits. */
function timerDueAt(entry: SessionEntry, id: string, nowMs: number): number {
	const timer = entry.timers.get(id);
	return timer === undefined ? nowMs : Date.parse(timer.createdAt) + timer.seconds * 1000;
}

/**
 * When the heartbeat ticks next.
 *
 * The base is the last tick's own timestamp, not `tick`: that counter advances once per
 * `setInterval` callback, and Node coalesces the callbacks it misses during a stall, so after one
 * the counter lags real time forever and the countdown pinned at `0:00` while the heartbeat was
 * alive. An entry written before `lastTickAt` existed falls back to the next boundary after
 * `createdAt`, which is never in the past either.
 */
function heartbeatDueAt(entry: SessionEntry, nowMs: number): number {
	const state = entry.heartbeat?.state;
	if (state === undefined) {
		return nowMs;
	}
	const intervalMs = Math.max(1, state.intervalSeconds) * 1000;
	const createdAt = Date.parse(state.createdAt);
	if (!Number.isFinite(createdAt)) {
		return nowMs;
	}
	const lastTickAt = state.lastTickAt === undefined ? Number.NaN : Date.parse(state.lastTickAt);
	return Number.isFinite(lastTickAt)
		? lastTickAt + intervalMs
		: createdAt + (Math.floor((nowMs - createdAt) / intervalMs) + 1) * intervalMs;
}

/** The entry this session binds to, if any; a throw from the registry is the caller's to absorb. */
function sessionEntry(context: DescribeContext): SessionEntry | undefined {
	for (const [key, entry] of registry()) {
		if (entry.version === 1 && context.sessionIds.includes(key)) {
			return entry;
		}
	}
	return undefined;
}

type QueuedMessage = SessionEntry["pending"][number];
type WakeOwner = { timerId: string } | "heartbeat" | undefined;

/**
 * Who owes a queued wake. A heartbeat tick names its heartbeat; a timer wake is read
 * from its message details, since the timer is deleted before its wake is queued.
 * An owner that is gone, or a legacy wake with no owner, is unaccounted.
 */
function wakeOwner(entry: SessionEntry, queued: QueuedMessage | undefined): WakeOwner {
	if (queued === undefined) {
		return undefined;
	}
	if (queued.heartbeatId !== undefined) {
		return entry.heartbeat?.state.id === queued.heartbeatId ? "heartbeat" : undefined;
	}
	const { type, timerId } = queued.message.details;
	return type === "timer" && typeof timerId === "string" && timerId.length > 0 ? { timerId } : undefined;
}

/** The queued message a `pending:<seq>` id names; a legacy id has no seq and names none. */
function queuedFor(entry: SessionEntry, seq: string): QueuedMessage | undefined {
	if (!/^\d+$/.test(seq)) {
		return undefined;
	}
	const wanted = Number(seq);
	return entry.pending.find((queued) => queued.seq === wanted);
}

/**
 * Describes one session's armed work as the footer segment: `timer-1 0:42`,
 * `2 timers: timer-1 0:42, timer-2 1:05`, `heartbeat 4:30 · 2 timers: …`.
 * Queued wakes fold into their owner; a wake with no owner reads `wake queued`.
 * Returns `null` when nothing is armed or the registry cannot be read. Never throws.
 */
export function describeArmedWork(items: readonly BackgroundWorkItem[], context: DescribeContext): string | null {
	try {
		const entry = sessionEntry(context);
		if (entry === undefined) {
			return null;
		}
		const timers = new Map<string, number>();
		let heartbeat: number | undefined;
		let wakes = 0;
		for (const item of items) {
			// Items for another session say nothing about this one.
			if (!context.sessionIds.includes(item.sessionId)) {
				continue;
			}
			if (item.id.startsWith(TIMER_PREFIX)) {
				const id = item.id.slice(TIMER_PREFIX.length);
				timers.set(id, timerDueAt(entry, id, context.nowMs));
			} else if (item.id.startsWith(HEARTBEAT_PREFIX)) {
				heartbeat = heartbeatDueAt(entry, context.nowMs);
			} else if (item.id.startsWith(PENDING_PREFIX)) {
				const owner = wakeOwner(entry, queuedFor(entry, item.id.slice(PENDING_PREFIX.length)));
				if (owner === "heartbeat") {
					heartbeat ??= heartbeatDueAt(entry, context.nowMs);
				} else if (owner === undefined) {
					wakes++;
				} else if (!timers.has(owner.timerId)) {
					timers.set(owner.timerId, timerDueAt(entry, owner.timerId, context.nowMs));
				}
			}
		}
		return describeArmed(
			{ heartbeat, timers: [...timers].map(([id, dueAt]) => ({ id, dueAt })), wakes },
			context.nowMs,
		);
	} catch {
		return null;
	}
}

function displayPresent(): boolean {
	try {
		return listBackgroundWorkDisplayProviders().some((provider) => provider.name === PROVIDER_NAME);
	} catch {
		// A malformed display provider from another extension makes the list throw. Treat that as absent so
		// registration still runs: a same-name registration replaces the old one, so a re-register is harmless.
		return false;
	}
}

/**
 * Registers the display provider once per process, beside the v1 provider. A reload replaces the
 * existing registration; any other session start registers only when no pi-heartbeat display is
 * present. The disposer is never called: other sessions in the process still need the provider.
 */
export function registerDisplayProvider(reason: string): void {
	if (reason !== "reload" && displayPresent()) {
		return;
	}
	try {
		registerBackgroundWorkDisplayProvider({ name: PROVIDER_NAME, describe: describeArmedWork });
	} catch {
		// A malformed display registry must not break session binding.
	}
}
