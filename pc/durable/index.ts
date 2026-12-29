// Timers and a heartbeat, in bb: the same tools the pi CLI's pi-heartbeat gives
// the agent, with the same words, the same longest wait and the same behaviour
// through a restart — for the agent service behind bb (main's ruling 2026-12-23,
// lane bb-timers).
//
// WHAT THIS FILE IS, AND IS NOT. It is the ADAPTER: the durable half pc-agentd loads
// (a plain ESM factory `(host) => Extension`, extensions.ts), the four tools, and the
// two Durable tasks that own the sleeps. Every waking SENTENCE comes from
// ../words.ts and the longest wait from ../wait-limit.ts, which Pi Roam's pc-timers imports too, so the same timer reads the same
// in both apps.
//
// NO IMPORT BEYOND THIS FOLDER AND NODE'S OWN. A durable half is loaded from the tree
// the converge stages (/opt/pc-agentd/timers), where no node_modules is reachable, so
// the tools are plain objects and the tasks are plain definitions — the way pi-usage's
// provider_usage and pc-napkin's half are, never `defineTool()`/`defineTask()` from a
// package this file cannot resolve.
//
// WHY A TASK AND NOT A TIMER: pi-durable stores a task's sleep, so a wake survives a
// restart of pc-agentd AND of the slice. A timer that came due while the slice was down
// wakes once, at the next pass, and says it is late (lateNote below).
//
// THE WAKE IS THE OP, NOT A TURN INSIDE THE HARNESS. A task cannot start a bb turn by
// itself: the bridge inside bb is the only side that can ask bb for one. So a due timer
// commits the same `pc.thread-send-request` entry the agent's send_to_thread commits
// (src/threadsend.ts), and the bridge starts the turn and answers with thread-result.
// The task needs no waiter: the answer is committed to this conversation's journal.
//
// THE STOP RULE IS THE BRIDGE's: a person's Stop on a chat is not a timer's death (a
// background task is excluded from conversation aborts, as the CLI's timers are), but a
// wake that was already queued when they pressed Stop is refused there rather than
// starting the chat again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { LONGEST_WAIT, waitRefusal } from "../wait-limit.ts";
import { waitPlace } from "../wait-place.ts";
import {
  CANCEL_TOOL,
  countedSoFar,
  HEARTBEAT_DEFAULT,
  HEARTBEAT_TEXT,
  heartbeatEnded,
  heartbeatStarted,
  heartbeatStatus,
  heartbeatText,
  idRefusal,
  lateNote,
  LIST_DESCRIPTION,
  listText,
  nameTaken,
  TIMER_TEXT,
  timerCancelled,
  timerNumber,
  timerSet,
  timerText,
  TOOLS,
} from "../words.ts";

const { timer: TIMER_TOOL, list: LIST_TOOL, heartbeat: HEARTBEAT_TOOL } = TOOLS;

/** The journal entry a wake is committed as (src/threadsend.ts's, by its literal:
 *  a half carries no import of the daemon's own src tree). */
export const THREAD_SEND_REQUEST_ENTRY = "pc.thread-send-request";

/** A timer task's name: the durable half's own, so a restart finds its definition. */
export const TIMER_TASK = "pc.timers.timer";
export const HEARTBEAT_TASK = "pc.timers.heartbeat";

type ToolAnswer = { output: { type: "text"; text: string }[]; isError?: boolean };

/** What this half uses of what the host gives it (extensions.ts). */
type Host = {
  readonly name: string;
  log(message: string): void;
  readonly home: string;
  /** The person's pi folder on this machine. */
  readonly piDir: string;
  readonly dataDir: string;
  /** Whether a run goes on in this conversation, asked in a commit before its first table write; a pc-agentd from before it has none. */
  runGoesOn?(tx: any, conversationId: number): Promise<boolean>;
};

/** What is armed in one conversation. A MAP of ids, written by the tools and read
 *  by list; a task's own input carries what it needs to wake, so a lost record
 *  never loses a wake (and a cancelled one is remembered by id). */
type Armed = { dueAt: number; seconds: number; message: string; task: string };
type Heartbeat = { id: number; intervalSeconds: number; message: string; tick: number; startedAt: number; task: string };
type Chat = {
  timers: Record<string, Armed>;
  heartbeat?: Heartbeat;
  heartbeats: number;
  /** The highest `timer-N` this chat has had, never given twice; absent in a chat from before it was kept. */
  highest?: number;
};
type Store = { v: 1; chats: Record<string, Chat>; cancelled: Record<string, number> };

/** The store, read fresh at every call: a daemon that reloads halves, two tasks and
 *  a tool all see one file, and there is no in-memory copy to go stale. */
function readStore(file: string): Store {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed !== null && typeof parsed === "object" && parsed.chats !== null && typeof parsed.chats === "object") {
      return { v: 1, chats: parsed.chats, cancelled: parsed.cancelled !== null && typeof parsed.cancelled === "object" ? parsed.cancelled : {} };
    }
  } catch {
    /* no file yet, or not JSON: an empty store is a chat with nothing armed */
  }
  return { v: 1, chats: {}, cancelled: {} };
}

function writeStore(file: string, store: Store): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Cancellations are remembered for a day: long enough that a task which slept
  // through the cancel sees it, short enough that the file never grows.
  const now = Date.now();
  for (const [id, at] of Object.entries(store.cancelled)) if (now - at > 86_400_000) delete store.cancelled[id];
  writeFileSync(file, JSON.stringify(store), { mode: 0o600 });
}

function chatOf(store: Store, conversation: string): Chat {
  const held = store.chats[conversation];
  if (held !== undefined && typeof held === "object") {
    held.timers = held.timers ?? {};
    return held;
  }
  const made: Chat = { timers: {}, heartbeats: 0, highest: 0 };
  store.chats[conversation] = made;
  return made;
}

/** One tool declaration: the CLI's name, description and parameters, hand-written
 *  because a durable half carries no schema package (see the header). */
function tool(name: string, description: string, properties: Record<string, unknown>, answer: (args: Record<string, any>, api: any, context: any) => Promise<string>) {
  return {
    name,
    description,
    parameters: { type: "object", properties, additionalProperties: false },
    async execute(args: Record<string, any>, api: any, context: any): Promise<ToolAnswer> {
      try {
        return { output: [{ type: "text", text: await answer(args ?? {}, api, context) }] };
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return { output: [{ type: "text", text: why.slice(0, 400) }], isError: true };
      }
    },
  };
}

/** The conversation's own bb thread: the LAST `pc.thread` entry, because a rewind
 *  binds the thread to a new conversation whose own entry comes after the history it
 *  inherited. Empty when the conversation was never bound (nothing to wake). */
async function ownThread(runtime: any, context: any): Promise<string> {
  let cursor: unknown;
  let thread = "";
  do {
    const page: any = await runtime.entries({ order: "ascending" }, 500, cursor, context);
    for (const entry of page.items) {
      if (entry.kind === "pc.thread" && typeof entry.data?.thread === "string" && entry.data.thread !== "") thread = entry.data.thread;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return thread;
}

/** The wake a timer fires: the shared words, the late note when the slice was not
 *  running, and the stable ids that make a replay ONE turn at the bridge. */
function wakeData(requestId: string, idempotencyKey: string, thread: string, text: string, at: number, run: { running?: boolean }) {
  return {
    kind: THREAD_SEND_REQUEST_ENTRY,
    data: { requestId, thread, text, mode: "start", idempotencyKey, at, ...run },
  };
}

/** The durable half pc-agentd installs: the four tools and the two tasks. */
export default function factory(host: Host) {
  const storePath = path.join(host.dataDir, "timers.json");
  /** Whether the wake came inside a run or after one. pc-agentd tells bb the two in another order, and can't always see it later. */
  const runNow = async (tx: any, conversationId: number) => (host.runGoesOn === undefined ? {} : { running: await host.runGoesOn(tx, conversationId) });

  // --- the tasks -----------------------------------------------------------
  //
  // A task's own input carries its words and its deadline, so a wake never depends
  // on the store being intact: a lost record is a lost LIST line, never a lost wake.
  // The store is consulted for one thing only — whether this timer or heartbeat was
  // cancelled while it slept — and a cancel writes that down before it says so.

  const TimerTaskDef = {
    name: TIMER_TASK,
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: (task: any, runtime: any, context: any) =>
        runtime.commit(
          () => ({
            status: "sleeping",
            // Due already (a restart that outlived it, or a slice that was locked):
            // wake at the next pass.
            until: Math.max(task.input.dueAt, runtime.now()),
            checkpoint: { phase: "deliver" },
          }),
          context,
        ),
      deliver: async (task: any, runtime: any, context: any) => {
        const { timer, seconds, message, dueAt } = task.input;
        const { conversationId } = runtime;
        // THE THREAD IS READ BEFORE THE COMMIT, never inside it: ownThread is a
        // harness read, and a read inside a commit callback waits for the commit
        // that holds the line. Inside, the first live timer sat in `running` for as
        // long as it was left and never woke anyone (measured 2026-12-23, sandbox
        // bb-timers: task 45, deliver, no entry, no error in the log).
        const thread = await ownThread(runtime, context);
        return runtime.commit(async (tx: any) => {
          const store = readStore(storePath);
          if (store.cancelled[String(runtime.taskId)] !== undefined) {
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }
          const chat = store.chats[String(conversationId)];
          if (chat !== undefined) delete chat.timers[timer];
          writeStore(storePath, store);
          if (thread === "") {
            // Nothing to wake: say it in the daemon's own log rather than writing a
            // request no bridge can place.
            host.log("pc-timers: timer [" + String(timer) + "] came due in a conversation with no bb thread");
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }
          const late = lateNote(Math.max(0, Math.round((runtime.now() - dueAt) / 1000)));
          await tx.appendEntry(conversationId, wakeData("timer:" + String(runtime.taskId), "pc-timers:" + String(runtime.taskId), thread, timerText(String(timer), Number(seconds), String(message)) + late, runtime.now(), await runNow(tx, conversationId)));
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }, context);
      },
    },
    // A task aborted another way still leaves nothing armed in the store.
    abort: async (_task: any, runtime: any, context: any) =>
      runtime.commit(() => {
        const store = readStore(storePath);
        const chat = store.chats[String(runtime.conversationId)];
        if (chat !== undefined) {
          for (const [id, armed] of Object.entries(chat.timers)) if (armed.task === String(runtime.taskId)) delete chat.timers[id];
        }
        writeStore(storePath, store);
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context),
  };

  const HeartbeatTaskDef = {
    name: HEARTBEAT_TASK,
    version: 1,
    // The first ping comes after one interval, as the pi CLI's setInterval does.
    initial: () => ({ phase: "first", tick: 1 }),
    phases: {
      first: (task: any, runtime: any, context: any) =>
        runtime.commit(
          () => ({
            status: "sleeping",
            // One interval on the harness's own clock; a restart inside it resumes
            // what remains (Durable does not re-run this phase to resume a sleep).
            until: runtime.now() + Number(task.input.intervalSeconds) * 1000,
            checkpoint: { phase: "tick", tick: 1 },
          }),
          context,
        ),
      tick: async (task: any, runtime: any, context: any) => {
        const { heartbeat, intervalSeconds, message, startedAt } = task.input;
        const { conversationId } = runtime;
        const { tick } = task.state.checkpoint;
        // Before the commit, for the reason deliver() gives above.
        const thread = await ownThread(runtime, context);
        return runtime.commit(async (tx: any) => {
          const store = readStore(storePath);
          // THE KEY A STOP WRITES is the task id and nothing else (the timer below,
          // and every writer of store.cancelled, use String(taskId)). This read used
          // a "heartbeat:" prefix that nothing ever wrote, so a stopped heartbeat
          // kept ticking: measured 2026-12-23 in sandbox bb-timers — "stop the
          // heartbeat" answered "stopped", wrote cancelled[41], and ticks 3 to 6
          // still woke the chat.
          const key = "heartbeat:" + String(runtime.taskId);
          if (store.cancelled[String(runtime.taskId)] !== undefined) {
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }
          const chat = chatOf(store, String(conversationId));
          if (chat.heartbeat?.task === String(runtime.taskId)) chat.heartbeat.tick = Number(tick);
          writeStore(storePath, store);
          if (thread === "") {
            host.log("pc-timers: heartbeat #" + String(heartbeat) + " pinged in a conversation with no bb thread");
          } else {
            await tx.appendEntry(
              conversationId,
              wakeData(key + ":" + String(tick), "pc-timers:" + key + ":" + String(tick), thread, heartbeatText(Number(heartbeat), Number(tick), Number(intervalSeconds), String(message)), runtime.now(), await runNow(tx, conversationId)),
            );
          }
          return { status: "sleeping", until: runtime.now() + Number(intervalSeconds) * 1000, checkpoint: { phase: "tick", tick: Number(tick) + 1 } };
        }, context);
      },
    },
    abort: async (_task: any, runtime: any, context: any) =>
      runtime.commit(() => {
        const store = readStore(storePath);
        const chat = store.chats[String(runtime.conversationId)];
        if (chat?.heartbeat?.task === String(runtime.taskId)) delete chat.heartbeat;
        writeStore(storePath, store);
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context),
  };

  // A task is its definition WRAPPED, and BOTH sides want the wrapper: the registry
  // reads `task.definition.name` (a bare definition is refused at install), and
  // `tx.createTask(task, ...)` reads `task.definition.initial` — handing it the bare
  // definition threw "Cannot read properties of undefined (reading 'initial')" on the
  // first live bb timer (measured 2026-12-23 in sandbox bb-timers). `defineTask()` is
  // exactly this shape, and this half carries no package to call it.
  const TimerTask = { definition: TimerTaskDef };
  const HeartbeatTask = { definition: HeartbeatTaskDef };

  return {
    name: "pc-timers",
    tasks: [TimerTask, HeartbeatTask],
    tools: [
      tool(
        TIMER_TOOL,
        TIMER_TEXT.description(LONGEST_WAIT),
        {
          seconds: { type: "number", minimum: 1, description: TIMER_TEXT.seconds },
          message: { type: "string", description: TIMER_TEXT.message },
          id: { type: "string", description: TIMER_TEXT.id },
        },
        async (args, api, context) => {
          const seconds = Number(args.seconds ?? 0);
          if (!Number.isFinite(seconds) || seconds < 1) throw new Error("seconds must be at least 1");
          const refusal = waitRefusal("timer", seconds, await waitPlace(api, context, host.piDir));
          if (refusal !== undefined) throw new Error(refusal);
          const message = String(args.message ?? "");
          if (message.trim() === "") throw new Error("message must say what the woken agent should do");
          const wanted = args.id === undefined || args.id === "" ? undefined : String(args.id);
          if (wanted !== undefined) {
            const why = idRefusal(wanted);
            if (why !== undefined) throw new Error(why);
          }
          const store0 = readStore(storePath);
          const chat0 = chatOf(store0, String(api.conversationId));
          const highest = countedSoFar(chat0.highest, Object.keys(chat0.timers));
          const timer = wanted ?? "timer-" + String(highest + 1);
          if (wanted !== undefined && chat0.timers[timer] !== undefined) {
            throw new Error(nameTaken(timer));
          }
          // Kept before the commit's wait: two timers set in the same moment must not get one number.
          chat0.highest = wanted === undefined ? highest + 1 : Math.max(highest, timerNumber(timer));
          writeStore(storePath, store0);
          const dueAt = api.now() + seconds * 1000;
          // THE TASK IS CREATED FIRST, THEN THE RECORD: a crash between the two leaves
          // a task that still wakes (the record's absence is not a cancellation), never
          // a record for a timer nothing will fire.
          const taskId = await api.commit(
            (tx: any) =>
              tx.createTask(TimerTask, { timer, seconds, message, dueAt }, { ownership: { kind: "conversation" }, background: true }),
            context,
          );
          const store = readStore(storePath);
          const chat = chatOf(store, String(api.conversationId));
          chat.timers[timer] = { dueAt, seconds, message, task: String(taskId) };
          writeStore(storePath, store);
          return timerSet(timer, seconds, message);
        },
      ),
      tool(
        CANCEL_TOOL.name,
        CANCEL_TOOL.description,
        { id: { type: "string", description: CANCEL_TOOL.id } },
        async (args, api) => {
          const id = String(args.id ?? "");
          if (id === "") throw new Error("id must name the timer to cancel");
          const store = readStore(storePath);
          const chat = chatOf(store, String(api.conversationId));
          const armed = chat.timers[id];
          if (armed === undefined) return timerCancelled(id, false).text;
          // THE CANCEL IS WRITTEN BEFORE THE ANSWER: the task may be asleep and will
          // read this file when it wakes, which is what makes the cancel true without an
          // abort the half cannot reach.
          store.cancelled[armed.task] = Date.now();
          delete chat.timers[id];
          writeStore(storePath, store);
          return timerCancelled(id, true).text;
        },
      ),
      tool(
        LIST_TOOL,
        LIST_DESCRIPTION,
        {},
        async (_args, api) => {
          const store = readStore(storePath);
          const chat = store.chats[String(api.conversationId)];
          const timers = Object.entries(chat?.timers ?? {}).map(([id, armed]) => ({ id, dueAt: armed.dueAt, message: armed.message }));
          return listText(timers, chat?.heartbeat, api.now());
        },
      ),
      tool(
        HEARTBEAT_TOOL,
        HEARTBEAT_TEXT.description(LONGEST_WAIT),
        {
          action: { type: "string", enum: ["start", "stop", "status"] },
          interval_seconds: { type: "number", minimum: 10, description: HEARTBEAT_TEXT.interval },
          message: { type: "string", description: HEARTBEAT_TEXT.message },
        },
        async (args, api, context) => {
          const action = String(args.action ?? "status");
          const store0 = readStore(storePath);
          const chat0 = chatOf(store0, String(api.conversationId));
          const running = chat0.heartbeat;
          if (action === "status") return heartbeatStatus(running, Object.keys(chat0.timers));
          if (action === "stop") {
            if (running === undefined) return heartbeatEnded(undefined);
            store0.cancelled[running.task] = Date.now();
            delete chat0.heartbeat;
            writeStore(storePath, store0);
            return heartbeatEnded(running);
          }
          if (action !== "start") throw new Error('action must be start, stop or status');
          const intervalSeconds = args.interval_seconds === undefined ? HEARTBEAT_DEFAULT.seconds : Number(args.interval_seconds);
          if (!Number.isFinite(intervalSeconds) || intervalSeconds < 10) throw new Error("a heartbeat's interval is at least 10 s");
          const refusal = waitRefusal("heartbeat", intervalSeconds, await waitPlace(api, context, host.piDir));
          if (refusal !== undefined) throw new Error(refusal);
          const message = args.message === undefined || String(args.message).trim() === "" ? HEARTBEAT_DEFAULT.message : String(args.message);
          if (running !== undefined) {
            store0.cancelled[running.task] = Date.now();
            delete chat0.heartbeat;
            writeStore(storePath, store0);
          }
          const startedAt = api.now();
          const store1 = readStore(storePath);
          const chat1 = chatOf(store1, String(api.conversationId));
          // THE NUMBER KEEPS COUNTING, as the CLI's counter does: a stop deletes the
          // record, so the next heartbeat after one is #2, not #1 again.
          const id = (chat1.heartbeats ?? 0) + 1;
          // The task first, the record after: the same order as a timer's arm.
          const taskId = await api.commit(
            (tx: any) =>
              tx.createTask(HeartbeatTask, { heartbeat: id, intervalSeconds, message, startedAt }, { ownership: { kind: "conversation" }, background: true }),
            context,
          );
          const store = readStore(storePath);
          const chat = chatOf(store, String(api.conversationId));
          chat.heartbeats = id;
          chat.heartbeat = { id, intervalSeconds, message, tick: 0, startedAt, task: String(taskId) };
          writeStore(storePath, store);
          return heartbeatStarted({ id, intervalSeconds, message });
        },
      ),
    ],
  };
}
