/**
 * Harness for reload-survival tests. An Activation is one activate() call (one
 * pi instance). A reload is `shutdown("reload")` on the old activation followed
 * by `start("reload")` on a fresh one bound to the same session key.
 *
 * Each session key owns a journal: a session tree of the custom entries this extension appends, with ids,
 * parent links and a leaf, plus the `branch_summary` a rewind leaves. It outlives an activation the way a
 * session file does, so a restart reads what the previous process wrote, and `crash()` can leave it with
 * owners that are no longer alive.
 */

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_WORK_REGISTRY_KEY, snapshotBackgroundWork } from "@cad0p/pi-background-work";
import type { TSchema } from "@sinclair/typebox";
import { afterAll, vi } from "vitest";
import activate from "../../src/index.js";
import { type PersistOwner, currentOwner, sameOwner } from "../../src/process-identity.js";
import { HEARTBEAT_STATE_ENTRY, type TimerStateRecord } from "../../src/session-state.js";

export type SentMessage = { customType: string; content: string; details?: Record<string, unknown> };
/** One entry of a session's journal, shaped as pi's `SessionEntry`: a `CustomEntry`, or a rewind's `branch_summary`. */
export type JournalEntry = {
	id: string;
	parentId: string | null;
	type: "custom" | "branch_summary";
	customType?: string;
	data?: unknown;
};

/** One session file: every entry in append order, and the leaf the next append hangs off. */
interface SessionTree {
	entries: JournalEntry[];
	leaf: string | null;
}

type Handler = (event: unknown, ctx: unknown) => unknown;
type ToolDef = {
	name: string;
	parameters: TSchema;
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: AbortSignal,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<unknown>;
};
type CommandDef = { handler: (args: string, ctx: unknown) => Promise<void> };
type RegistryEntry = { version: number; dispose(): void };

export interface Activation {
	key: string;
	sendMessage: ReturnType<typeof vi.fn<(message: SentMessage, options?: unknown) => void>>;
	appendEntry: ReturnType<typeof vi.fn<(customType: string, data?: unknown) => void>>;
	start(reason: string): void;
	shutdown(reason: string): void;
	setTimer(seconds: number, message: string, id?: string): Promise<unknown>;
	startHeartbeat(intervalSeconds: number, message: string): Promise<unknown>;
	stopHeartbeat(): Promise<unknown>;
	cancel(args: string): Promise<void>;
	/** The agent's own cancel, where `cancel` is the person's command. */
	cancelTool(id: string): Promise<unknown>;
	toolSchema(name: string): TSchema;
	/** Fire the `tool_call` guards as the runtime does; the last answer wins, as a block would. */
	toolCall(toolName: string, input: Record<string, unknown>): Promise<ToolCallEventResult | undefined>;
}

const SESSIONS = Symbol.for("pi-heartbeat.sessions");

/**
 * Where an activation without an explicit cwd runs: an empty temp directory, never the checkout. The
 * tools read `maxBackgroundWait` from the project's `.pi/` under the cwd, so the repository's own
 * policy would otherwise decide what the suite sees.
 */
const DEFAULT_CWD = mkdtempSync(join(tmpdir(), "pi-heartbeat-cwd-"));
afterAll(() => {
	rmSync(DEFAULT_CWD, { recursive: true, force: true });
});

/** Every activation this harness created, so resetSessions() can shut them all down. */
const ACTIVATIONS: Activation[] = [];
/** One session tree per key. */
const TREES = new Map<string, SessionTree>();

function tree(key: string): SessionTree {
	let session = TREES.get(key);
	if (session === undefined) {
		session = { entries: [], leaf: null };
		TREES.set(key, session);
	}
	return session;
}

/**
 * Every entry of this key's session, every branch, in file order: what `getEntries()` hands the extension.
 * Never cleared: a session file is not either.
 */
export function journal(key: string): readonly JournalEntry[] {
	return tree(key).entries;
}

/** Append one entry under the leaf and make it the leaf, as pi's `appendXXX()` does. Returns its id. */
export function append(key: string, entry: Pick<JournalEntry, "type" | "customType" | "data">): string {
	const session = tree(key);
	const id = randomUUID();
	session.entries.push({ ...entry, id, parentId: session.leaf });
	session.leaf = id;
	return id;
}

/** The current leaf: what an anchor records. */
export function leaf(key: string): string {
	const id = tree(key).leaf;
	if (id === null) {
		throw new Error(`session ${key} has no entries`);
	}
	return id;
}

/**
 * A tree rewind (`/tree`, navigate_tree): a `branch_summary` parented at `anchor` becomes the leaf, as
 * pi's `branchWithSummary()` does, and everything appended after the anchor is an abandoned branch.
 */
export function rewind(key: string, anchor: string): void {
	tree(key).leaf = anchor;
	append(key, { type: "branch_summary" });
}

/** Root->leaf through the parent links, as pi's `getBranch()` walks it. */
function branch(key: string): JournalEntry[] {
	const session = tree(key);
	const byId = new Map(session.entries.map((entry) => [entry.id, entry]));
	const path: JournalEntry[] = [];
	for (let entry = byId.get(session.leaf ?? ""); entry !== undefined; entry = byId.get(entry.parentId ?? "")) {
		path.unshift(entry);
	}
	return path;
}

/** `/fork`: the parent's active branch copied into a new session file, ids kept and re-chained, as `createBranchedSession()` does. */
export function forkBranch(parentKey: string, forkKey: string): void {
	const fork = tree(forkKey);
	for (const entry of branch(parentKey)) {
		fork.entries.push({ ...structuredClone(entry), parentId: fork.leaf });
		fork.leaf = entry.id;
	}
}

/** The `pi-heartbeat.state` records this key's log holds, in order. */
export function stateRecords(key: string): TimerStateRecord[] {
	return journal(key)
		.filter((entry) => entry.customType === HEARTBEAT_STATE_ENTRY)
		.map((entry) => entry.data as TimerStateRecord);
}

/** The operations of this key's log, for asserting order without spelling out every field. */
export function stateOps(key: string): string[] {
	return stateRecords(key).map((record) => (record.op === "heartbeat" ? `heartbeat:${record.action}` : record.op));
}

export function sessionRegistry(): Map<string, RegistryEntry> {
	const host = globalThis as unknown as Record<symbol, Map<string, RegistryEntry> | undefined>;
	host[SESSIONS] ??= new Map();
	return host[SESSIONS];
}

/**
 * Shut down every activation this harness created and empty the registry. Call in afterEach.
 *
 * A standalone copy (a second activation on a key that is already live) is not in the registry: its entry is
 * created inside TimerManager.bind()->attach() and never registered, so disposing the registry alone left its
 * timers running into later tests. shutdown("quit") disposes that activation's entry — a shared, adopted entry
 * included — which is why teardown runs after a test's assertions; only the registry slot is ownership-checked.
 */
export function resetSessions(): void {
	for (const act of ACTIVATIONS.splice(0)) act.shutdown("quit");
	const sessions = sessionRegistry();
	for (const entry of sessions.values()) {
		entry.dispose();
	}
	sessions.clear();
}

/** An owner that no probe can find alive: dead pid, and a boot id no host reports. */
const DEAD_OWNER: PersistOwner = { pid: 999999, boot: "dead", start: "0", uptime: 0 };

/** A dead owner, for a record seeded by hand as a previous process would have left it. */
export function deadOwner(): PersistOwner {
	return { ...DEAD_OWNER };
}

/** Session files by key, for the one test that needs a real file behind `getSessionFile()`. */
const SESSION_FILES = new Map<string, string>();

/** Point one key's `sessionManager.getSessionFile()` at a real path. */
export function setSessionFile(key: string, file: string): void {
	SESSION_FILES.set(key, file);
}

/** Crashes so far: each one's dead owner is distinct from every earlier one's. */
let crashes = 0;

function holdsOwner(value: unknown): value is { owner: PersistOwner } {
	return typeof value === "object" && value !== null && "owner" in value;
}

/**
 * A process death: no `session_shutdown`, so the `clear` a replacement would write is not in the log.
 *
 * Teardown still has to release the in-memory timers, so it runs `resetSessions()` and then drops the
 * records those shutdowns appended, leaving the log exactly as the killed process left it. The leaf is the
 * last entry of the file, as pi sets it on load. Every record this process wrote is then re-owned by a dead
 * process of its own, one per crash, so a restart has to recover from the log alone and every process
 * generation keeps a distinct owner, as a real restart's pid and start time do.
 */
export function crash(key: string): void {
	const saved = new Map([...TREES].map(([name, session]) => [name, session.entries.length]));
	resetSessions();
	for (const [name, session] of TREES) {
		session.entries.length = saved.get(name) ?? 0;
		session.leaf = session.entries.at(-1)?.id ?? null;
	}
	crashes++;
	const dead: PersistOwner = { pid: DEAD_OWNER.pid - crashes, boot: `dead-${crashes}`, start: "0", uptime: 0 };
	const self = currentOwner();
	for (const entry of journal(key)) {
		if (holdsOwner(entry.data) && sameOwner(entry.data.owner, self)) {
			entry.data.owner = dead;
		}
	}
}

/** A crash followed by a new process opening the same session. */
export function restart(key: string): Activation {
	crash(key);
	const act = activation(key);
	act.start("startup");
	return act;
}

/** The owner of a still-armed record this harness wrote, for a record that must read as alive. */
export function liveOwner(): PersistOwner {
	return currentOwner();
}

export function activation(
	key: string = randomUUID(),
	options: { cwd?: string; model?: { promptCache?: { short?: number } } } = {},
): Activation {
	const handlers = new Map<string, Handler[]>();
	const tools = new Map<string, ToolDef>();
	const commands = new Map<string, CommandDef>();
	const sendMessage = vi.fn<(message: SentMessage, options?: unknown) => void>();
	const appendEntry = vi.fn<(customType: string, data?: unknown) => void>((customType, data) => {
		append(key, { type: "custom", customType, data });
	});

	const pi = {
		sendMessage,
		appendEntry,
		on: (event: string, handler: Handler) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool: (tool: ToolDef) => {
			tools.set(tool.name, tool);
		},
		registerCommand: (name: string, def: CommandDef) => {
			commands.set(name, def);
		},
	};
	activate(pi as unknown as ExtensionAPI);

	const ctx = {
		// The tools read `maxBackgroundWait` from background-work.json under this directory.
		cwd: options.cwd ?? DEFAULT_CWD,
		model: options.model,
		sessionManager: {
			getSessionId: () => key,
			getSessionFile: () => SESSION_FILES.get(key),
			// File order and root->leaf, as pi returns them: an entry appended now is visible to the next call.
			getEntries: () => [...journal(key)],
			getBranch: () => branch(key),
		},
		ui: { notify: vi.fn() },
	};
	const fire = (event: string, reason: string) => {
		for (const handler of handlers.get(event) ?? []) {
			handler({ reason }, ctx);
		}
	};
	const call = (name: string, params: Record<string, unknown>) => {
		const tool = tools.get(name);
		if (!tool) {
			throw new Error(`tool ${name} not registered`);
		}
		return tool.execute(name, params, undefined, undefined, ctx);
	};

	const act: Activation = {
		key,
		sendMessage,
		appendEntry,
		start: (reason) => fire("session_start", reason),
		shutdown: (reason) => fire("session_shutdown", reason),
		setTimer: (seconds, message, id) => call("timer", { seconds, message, id }),
		startHeartbeat: (interval_seconds, message) =>
			call("heartbeat", { action: "start", interval_seconds, message }),
		stopHeartbeat: () => call("heartbeat", { action: "stop" }),
		cancel: async (args) => {
			await commands.get("cancel-timer")?.handler(args, ctx);
		},
		cancelTool: (id) => call("cancel_timer", { id }),
		toolSchema: (name) => {
			const tool = tools.get(name);
			if (!tool) {
				throw new Error(`tool ${name} not registered`);
			}
			return tool.parameters;
		},
		toolCall: async (toolName, input) => {
			let result: ToolCallEventResult | undefined;
			for (const handler of handlers.get("tool_call") ?? []) {
				const answer = (await handler({ type: "tool_call", toolCallId: toolName, toolName, input }, ctx)) as
					| ToolCallEventResult
					| undefined;
				result = answer ?? result;
			}
			return result;
		},
	};
	ACTIVATIONS.push(act);
	return act;
}

export function sentContents(act: Activation): string[] {
	return act.sendMessage.mock.calls.map(([message]) => message.content);
}

/** Ids the package's validating snapshot reports for one session. */
export function listedWork(key: string): string[] {
	return snapshotBackgroundWork([key]).items.map((item) => item.id);
}

/** Clear the package's process-wide provider registry. Call in beforeEach. */
export function resetBackgroundWork(): void {
	Reflect.deleteProperty(globalThis, Symbol.for(BACKGROUND_WORK_REGISTRY_KEY));
}
