// Timers and a heartbeat, in bb: the same two tools the pi CLI's pi-heartbeat gives
// the agent, with the same words, the same 30-minute cap and the same behaviour
// through a restart — for the agent service behind bb (main's ruling 2026-12-23,
// lane bb-timers).
//
// WHAT THIS FILE IS, AND IS NOT. It is the ADAPTER: the durable half pc-agentd loads
// (a plain ESM factory `(host) => Extension`, extensions.ts), the four tools, and the
// two Durable tasks that own the sleeps. Every waking SENTENCE and the cap come from
// ../words.ts, which Pi Roam's pc-timers imports too, so the same timer reads the same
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
import { countedSoFar, DEFAULT_MAX_WAIT_MINUTES, heartbeatText, lateNote, timerNumber, timerText } from "../words.ts";

/** What the four tools are called: the pi CLI's own two names (`timer`,
 *  `heartbeat`), and Pi Roam's two management tools, so one request is the same
 *  request in both apps. */
export const TIMER_TOOL = "timer";
export const CANCEL_TOOL = "cancel_timer";
export const LIST_TOOL = "list_timers";
export const HEARTBEAT_TOOL = "heartbeat";

/** The journal entry a wake is committed as (src/threadsend.ts's, by its literal:
 *  a half carries no import of the daemon's own src tree). */
export const THREAD_SEND_REQUEST_ENTRY = "pc.thread-send-request";

/** At most this many UTF-16 units in a timer id: the pi CLI's
 *  MAX_LISTABLE_TIMER_ID_LENGTH. */
const ID_MAX = 200;

/** A timer task's name: the durable half's own, so a restart finds its definition. */
export const TIMER_TASK = "pc.timers.timer";
export const HEARTBEAT_TASK = "pc.timers.heartbeat";

type ToolAnswer = { output: { type: "text"; text: string }[]; isError?: boolean };

/** What the host gives a half (extensions.ts): four fields, none of them UI. */
type Host = {
  readonly name: string;
  log(message: string): void;
  readonly home: string;
  readonly dataDir: string;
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

/** A timer id the pi CLI would take: no edge whitespace, no control characters. */
function listableId(id: string): boolean {
  if (id.length === 0 || id.length > ID_MAX || id.trim() !== id) return false;
  for (const char of id) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function idRefusal(id: string): string | undefined {
  if (listableId(id)) return undefined;
  if (id.length > ID_MAX) return "Refused: the id is " + String(id.length) + " UTF-16 units long; at most " + String(ID_MAX) + " are allowed.";
  return "Refused: an id may not be empty, start or end with a space, or hold a control character.";
}

/** Why a wait is refused, in the pi CLI's words (wait-limit.ts): the cap is said by
 *  its own name, so a person can find the setting that raises it. */
function waitRefusal(kind: "timer" | "heartbeat", seconds: number, capMinutes: number): string | undefined {
  const cap = capMinutes * 60;
  if (seconds <= cap) return undefined;
  const subject = kind === "timer" ? "A timer" : "A heartbeat interval";
  return (
    "Refused: " + String(seconds) + "s is longer than the 30-minute limit, which is " + String(capMinutes) +
    " minutes here. " + subject + " is background work, so it may not outlast that limit. Waits of " +
    String(capMinutes) + " minutes or less are accepted."
  );
}

/** When a moment is, counted from now, the way the pi CLI says it: "in 42s", "in 3 min". */
function inWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 90) return "in " + String(seconds) + "s";
  return "in " + String(Math.round(seconds / 60)) + " min";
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
function wakeData(requestId: string, idempotencyKey: string, thread: string, text: string, at: number) {
  return {
    kind: THREAD_SEND_REQUEST_ENTRY,
    data: { requestId, thread, text, mode: "start", idempotencyKey, at },
  };
}

/** The durable half pc-agentd installs: the four tools and the two tasks. */
export default function factory(host: Host) {
  const storePath = path.join(host.dataDir, "timers.json");
  const capMinutes = () => DEFAULT_MAX_WAIT_MINUTES;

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
          await tx.appendEntry(conversationId, wakeData("timer:" + String(runtime.taskId), "pc-timers:" + String(runtime.taskId), thread, timerText(String(timer), Number(seconds), String(message)) + late, runtime.now()));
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
              wakeData(key + ":" + String(tick), "pc-timers:" + key + ":" + String(tick), thread, heartbeatText(Number(heartbeat), Number(tick), Number(intervalSeconds), String(message)), runtime.now()),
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
        "Set a non-blocking timer. Answers at once — you go idle and the person can chat. When it fires you are woken with the message, as a turn of its own. " +
          "Use this instead of waiting in bash (no sleep, no polling). Several timers may run at once, each named.",
        {
          seconds: { type: "number", minimum: 1, description: "How long to wait, in seconds: at most " + String(DEFAULT_MAX_WAIT_MINUTES) + " minutes." },
          message: { type: "string", description: "What to tell the woken agent: what you are waiting for and what to do next." },
          id: { type: "string", description: "A name to cancel it by later; one is made when left out." },
        },
        async (args, api, context) => {
          const seconds = Number(args.seconds ?? 0);
          if (!Number.isFinite(seconds) || seconds < 1) throw new Error("seconds must be at least 1");
          const refusal = waitRefusal("timer", seconds, capMinutes());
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
            throw new Error("a timer [" + timer + "] is armed here already: cancel it first, or give another id");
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
          return (
            "Timer [" + timer + "] set for " + String(seconds) + "s. " +
            'You will be woken up with: "' + message + '". ' +
            "Finish your response — the person can chat freely while waiting."
          );
        },
      ),
      tool(
        CANCEL_TOOL,
        "Cancel one armed timer by its id, so it never wakes you. Answers whether it was armed; a timer that already fired, or was cancelled, is not an error.",
        { id: { type: "string", description: "The timer's id: from timer's answer or from list_timers." } },
        async (args, api) => {
          const id = String(args.id ?? "");
          if (id === "") throw new Error("id must name the timer to cancel");
          const store = readStore(storePath);
          const chat = chatOf(store, String(api.conversationId));
          const armed = chat.timers[id];
          if (armed === undefined) return "No timer [" + id + "] is armed here (nothing was cancelled).";
          // THE CANCEL IS WRITTEN BEFORE THE ANSWER: the task may be asleep and will
          // read this file when it wakes, which is what makes "it will not wake you"
          // true without an abort the half cannot reach.
          store.cancelled[armed.task] = Date.now();
          delete chat.timers[id];
          writeStore(storePath, store);
          return "Timer [" + id + "] cancelled: it will not wake you.";
        },
      ),
      tool(
        LIST_TOOL,
        "Lists what is armed in this chat: every timer with its id and how long until it fires, and the heartbeat if one runs, with its interval and how many ticks it has made.",
        {},
        async (_args, api) => {
          const store = readStore(storePath);
          const chat = store.chats[String(api.conversationId)];
          const timers = Object.entries(chat?.timers ?? {});
          const lines: string[] = [];
          if (timers.length === 0) lines.push("No timer is armed here.");
          for (const [id, armed] of timers) lines.push("Timer [" + id + "] fires " + inWords(armed.dueAt - api.now()) + ", saying: " + armed.message);
          const heartbeat = chat?.heartbeat;
          if (heartbeat === undefined) lines.push("No heartbeat is running here.");
          else lines.push("Heartbeat #" + String(heartbeat.id) + " every " + String(heartbeat.intervalSeconds) + "s, " + String(heartbeat.tick) + " ticks so far, saying: " + heartbeat.message);
          return lines.join("\n");
        },
      ),
      tool(
        HEARTBEAT_TOOL,
        "Starts, stops or reads a periodic heartbeat: every interval you are woken with the message, so you can check a long job. Answers at once — you go idle between pings. " +
          "Only one heartbeat runs in a chat; starting one stops the previous. Stop it when the work you watch is done.",
        {
          action: { type: "string", enum: ["start", "stop", "status"] },
          interval_seconds: { type: "number", minimum: 10, description: "Seconds between pings (60 when left out, at least 10): at most " + String(DEFAULT_MAX_WAIT_MINUTES) + " minutes." },
          message: { type: "string", description: "What each ping should say: what to check and what to do with it." },
        },
        async (args, api, context) => {
          const action = String(args.action ?? "status");
          const store0 = readStore(storePath);
          const chat0 = chatOf(store0, String(api.conversationId));
          const running = chat0.heartbeat;
          if (action === "status") {
            if (running === undefined) {
              const ids = Object.keys(chat0.timers);
              return "No heartbeat active. Active timers: " + (ids.length > 0 ? ids.join(", ") : "none") + ".";
            }
            return "Heartbeat #" + String(running.id) + " active — every " + String(running.intervalSeconds) + "s, " + String(running.tick) + ' ticks so far. Message: "' + running.message + '"';
          }
          if (action === "stop") {
            if (running === undefined) return "No heartbeat was running.";
            store0.cancelled[running.task] = Date.now();
            delete chat0.heartbeat;
            writeStore(storePath, store0);
            return "Heartbeat #" + String(running.id) + " stopped after " + String(running.tick) + " ticks.";
          }
          if (action !== "start") throw new Error('action must be start, stop or status');
          const intervalSeconds = args.interval_seconds === undefined ? 60 : Number(args.interval_seconds);
          if (!Number.isFinite(intervalSeconds) || intervalSeconds < 10) throw new Error("a heartbeat's interval is at least 10 s");
          const refusal = waitRefusal("heartbeat", intervalSeconds, capMinutes());
          if (refusal !== undefined) throw new Error(refusal);
          const message = args.message === undefined || String(args.message).trim() === "" ? "Periodic status check" : String(args.message);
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
          return (
            "Heartbeat #" + String(id) + " started — pinging every " + String(intervalSeconds) + "s. " +
            'Message: "' + message + '". Use heartbeat(action: "stop") to cancel. ' +
            "Finish your response — the person can chat freely."
          );
        },
      ),
    ],
  };
}
