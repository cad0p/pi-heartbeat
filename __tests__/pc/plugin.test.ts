// The timers plugin's own rules, at the tier that needs no browser, no server and no Durable: the
// part the harness builds the four tools from, and the two tasks' phases, each driven with a stub of
// what the harness gives them.
//
// WHY THESE ROWS: every one of them was a real defect measured in a pinned Pi Roam (build
// 202612210324) where the chat looked fine and nothing worked:
//   1. the longest wait could not be read in a tool call: every call threw, so a timer was never armed;
//   2. the tick counter was read off task.state instead of task.state.checkpoint: undefined reached
//      Chord, the heartbeat task faulted 4 ms after it was made, and it never pinged once;
//   3. every ping was admitted under the same requestId, and Durable dedups by it per conversation:
//      tick 1 arrived and ticks 2+ were dropped with no error anywhere.
import assert from "node:assert/strict";
import { test } from "vitest";
import { HeartbeatTask, TimersMadeDoc, TimerTask } from "../../pc/tasks.ts";

/** A HeldThing as the harness passes one: { thing, workspace, depth, kind, implements, ref, granted }. */
function held() {
	return {
		thing: "timers-1",
		workspace: "global",
		depth: 0,
		kind: "pc.timers.timers",
		implements: [],
		granted: new Set(["read"]),
		ref: { granted: new Set(["read"]) },
	};
}

type Tool = { name: string; execute: (args: unknown, api: unknown, context: unknown) => Promise<unknown> };

/** The part's tools for a held timers thing. The module is imported HERE and
 * not at the top of the file, so a worker facet that cannot be loaded is this row's red and not
 * every row's. */
async function partTools(): Promise<readonly Tool[]> {
	const module = (await import("../../pc/worker.ts")) as { timersPart?: unknown };
	assert.equal(
		typeof module.timersPart,
		"function",
		"worker.ts exports the part's body (timersPart), so its rules can run without a server",
	);
	const part = (module.timersPart as (things: unknown, open: unknown) => { tools?: readonly Tool[] })(
		[held()],
		() => undefined,
	);
	assert.ok(part.tools !== undefined, "the part gives tools while the timers thing is held");
	return part.tools;
}

function toolNamed(tools: readonly Tool[], name: string): Tool {
	const found = tools.find((tool) => tool.name === name);
	assert.ok(found !== undefined, "the part gives the " + name + " tool");
	return found;
}

type Created = { task: { definition: { name: string } }; input: unknown; options: unknown };

/** What a tool's api gives it: the clock, the conversation, and one commit over a stub tx. */
function apiOver(doc: unknown, created: Created[], made = { highest: 0 }, parent?: unknown, lifetime = 300) {
	return {
		now: () => 1_000_000,
		conversationId: 1,
		agent: async () => ({ model: { provider: "anthropic", modelId: "a" } }),
		models: { getModel: () => ({ promptCache: { short: lifetime } }) },
		commit: async (change: (tx: unknown) => Promise<unknown>) =>
			change({
				conversation: async () => ({ id: 1, parent }),
				doc: async (kind: unknown) => (kind === TimersMadeDoc ? made : doc),
				createTask: async (task: Created["task"], input: unknown, options: unknown) => {
					created.push({ task, input, options });
					return 7;
				},
			}),
	};
}

/** One heartbeat's tick phase, with the ping captured and each commit's answer kept. */
function heartbeatTick(tick: number) {
	const doc: { heartbeat: Record<string, unknown> } = {
		heartbeat: { id: 1, intervalSeconds: 10, message: "check the deploy", tick: tick - 1, startedAt: 500, task: "20" },
	};
	const admitted: Array<Record<string, unknown>> = [];
	const committed: unknown[] = [];
	const runtime = {
		taskId: 20,
		conversationId: 1,
		now: () => 10_000,
		conversation: async () => ({
			admit: async (_tx: unknown, draft: Record<string, unknown>) => {
				admitted.push(draft);
			},
		}),
		commit: async (change: (tx: unknown) => Promise<unknown>) => {
			committed.push(await change({ doc: async () => doc }));
		},
	};
	const task = {
		input: { heartbeat: 1, intervalSeconds: 10, message: "check the deploy", startedAt: 500 },
		state: { status: "running", checkpoint: { phase: "tick", tick } },
	};
	return {
		run: () => HeartbeatTask.definition.phases.tick(task as never, runtime as never, {} as never),
		doc,
		admitted,
		committed,
	};
}

test("row 1: set reads the longest wait, so a timer is armed", async () => {
	const doc: { timers: Record<string, unknown>; counted: boolean } = { timers: {}, counted: true };
	const created: Created[] = [];
	const answer = (await toolNamed(await partTools(), "timer").execute(
		{ seconds: 20, message: "the build is done" },
		apiOver(doc, created),
		{},
	)) as { output: Array<{ text: string }>; structuredOutput?: unknown };

	assert.match(answer.output[0].text ?? "", /Timer \[timer-1\] set for 20s/);
	assert.equal(answer.structuredOutput, undefined, "a script gets the words, as in the pi CLI");
	assert.equal(created.length, 1, "one durable timer task was made");
	assert.equal(created[0].task.definition.name, "pc.timers.timer");
	assert.deepEqual(doc.timers["timer-1"], { dueAt: 1_020_000, seconds: 20, message: "the build is done", task: "7" });
});

test("a timer's number is never given twice", async () => {
	const set = toolNamed(await partTools(), "timer");
	const arm = async (
		doc: { timers: Record<string, unknown>; counted?: boolean },
		made: { highest: number },
		id?: string,
		parent?: unknown,
	) => {
		const answer = (await set.execute({ seconds: 20, message: "m", id }, apiOver(doc, [], made, parent), {})) as {
			output: Array<{ text: string }>;
		};
		return /\[(.*?)\]/.exec(answer.output[0].text)?.[1];
	};
	const made = { highest: 0 };
	assert.equal(await arm({ timers: {}, counted: true }, made), "timer-1");
	assert.equal(await arm({ timers: {}, counted: true }, made), "timer-2", "timer-1 fired, its number stays used");
	assert.equal(await arm({ timers: {}, counted: true }, made, "timer-7"), "timer-7");
	assert.equal(await arm({ timers: {}, counted: true }, made), "timer-8", "after a number an agent chose itself");
	const older = { highest: 0 };
	assert.equal(await arm({ timers: {} }, older), "timer-101", "a chat from before the count starts past its old names");
	assert.equal(await arm({ timers: {} }, older), "timer-102");
	const fork = { conversationId: 1, at: 5 };
	assert.equal(await arm({ timers: {}, counted: true }, { highest: 4 }, undefined, fork), "timer-5", "a fork goes on counting");
	assert.equal(await arm({ timers: {}, counted: true }, { highest: 0 }, undefined, fork), "timer-101", "a fork of an older chat");
	const long = "timer-" + "9".repeat(15);
	assert.equal(await arm({ timers: {}, counted: true }, made, long), long);
	assert.equal(await arm({ timers: {}, counted: true }, made), "timer-1000000000000000");
	assert.equal(await arm({ timers: {}, counted: true }, made), "timer-1000000000000001");
});

test("the list says how often a heartbeat runs, for a person", async () => {
	const { armedLine, heartbeatLine } = await import("../../src/words.ts");
	assert.equal(heartbeatLine({ intervalSeconds: 270, tick: 0 }), "every 4:30, hasn't run yet");
	assert.equal(heartbeatLine({ intervalSeconds: 60, tick: 1 }), "every 1:00, ran once");
	assert.equal(armedLine(["timer-1"], { intervalSeconds: 270, tick: 3 }), "Timers: timer-1. Heartbeat: every 4:30, ran 3 times");
	assert.equal(armedLine([], undefined), "Timers: none. No heartbeat");
});

test("row 1b: a wait past what keeps the model's prompt cache is refused, and another model has another limit", async () => {
	const set = toolNamed(await partTools(), "timer");
	const wait = (seconds: number, lifetime: number) =>
		set.execute({ seconds, message: "wait" }, apiOver({ timers: {} }, [], undefined, undefined, lifetime), {});
	await assert.rejects(() => wait(30 * 60 + 1, 300), /keeps this model's prompt cache, which is 30 minutes here/);
	await assert.rejects(() => wait(54 * 60 + 1, 3600), /which is 54 minutes here/);
	await wait(54 * 60, 3600);
});

test("a bash call that ends in a long sleep is refused in the CLI's words, while the timers are held", async () => {
	const { timersPart } = await import("../../pc/worker.ts");
	const { sleepRefusal } = await import("../../src/wait-limit.ts");
	const part = timersPart([held()] as never, () => undefined) as { hooks: readonly { handlers: { beforeTool: Tool["execute"] } }[] };
	const named = (names: string[]) => names.map((name) => ({ name }));
	// As in a Pi Roam chat with code mode on: the model is offered `codemode` alone, its scripts call the rest.
	const ask = (name: string, args: unknown, callable = ["bash", "timer"], tools = ["codemode"]) => {
		const agent = async () => ({ model: { provider: "anthropic", modelId: "a" }, tools: named(tools), callable: named(callable) });
		return part.hooks[0].handlers.beforeTool({ name, arguments: args }, { ...apiOver({ timers: {} }, []), agent }, {});
	};
	const cap = { cwd: "/", agentDir: "/", model: { promptCache: { short: 300 } } } as never;
	assert.deepEqual(await ask("bash", { command: "npm run build && sleep 60" }), { block: sleepRefusal(60, cap) });
	assert.match(sleepRefusal(60, cap), /timer\(seconds: 60, /);
	assert.match(((await ask("bash", { command: "sleep 3600" })) as { block: string }).block, /tools would refuse it too/);
	for (const command of ["sleep 5", "sleep 60 && curl localhost", "npm test"]) assert.equal(await ask("bash", { command }), undefined);
	assert.equal(await ask("terminal", { command: "sleep 60" }), undefined);
	assert.deepEqual(await ask("bash", { command: "sleep 60" }, [], ["bash", "timer"]), { block: sleepRefusal(60, cap) }, "code mode off");
	assert.equal(await ask("bash", { command: "sleep 60" }, ["bash"]), undefined, "a helper without the timer tool");
	const none = timersPart([], () => undefined);
	assert.ok(!("hooks" in none), "without the timers thing there is no timer to use instead");
});

test("row 2: a heartbeat's tick counts from the phase checkpoint it woke at", async () => {
	const tick = heartbeatTick(2);
	await tick.run();
	assert.equal(tick.doc.heartbeat.tick, 2, "the record keeps the ping's own number");
	assert.deepEqual(tick.committed.at(-1), {
		status: "sleeping",
		until: 20_000,
		checkpoint: { phase: "tick", tick: 3 },
	});
});

test("row 3: each ping is admitted under its own request id", async () => {
	const ids: unknown[] = [];
	for (const tick of [1, 2, 3]) {
		const run = heartbeatTick(tick);
		await run.run();
		assert.equal(run.admitted.length, 1, "one ping per tick");
		ids.push(run.admitted[0].requestId);
	}
	assert.deepEqual(
		ids,
		["pc-timers:20:1", "pc-timers:20:2", "pc-timers:20:3"],
		"Durable dedups by requestId: one id per ping",
	);
});

test("row 3b: a timer's one wake keeps one request id, so a replay cannot wake the chat twice", async () => {
	const ids: unknown[] = [];
	for (const _ of [0, 1]) {
		const doc: { timers: Record<string, unknown> } = {
			timers: { "timer-1": { dueAt: 5, seconds: 5, message: "hi", task: "9" } },
		};
		const runtime = {
			taskId: 9,
			conversationId: 1,
			now: () => 10_000,
			conversation: async () => ({
				admit: async (_tx: unknown, draft: Record<string, unknown>) => {
					ids.push(draft.requestId);
				},
			}),
			commit: async (change: (tx: unknown) => Promise<unknown>) => change({ doc: async () => doc }),
		};
		await TimerTask.definition.phases.deliver(
			{ input: { timer: "timer-1", seconds: 5, message: "hi", dueAt: 5 } } as never,
			runtime as never,
			{} as never,
		);
	}
	assert.deepEqual(ids, ["pc-timers:9", "pc-timers:9"]);
});

test("row 5: the first ping waits one interval, as the CLI's setInterval does", async () => {
	const doc = { heartbeat: { id: 1, intervalSeconds: 300, message: "m", tick: 0, startedAt: 1_000_000, task: "20" } };
	const committed: unknown[] = [];
	const admitted: unknown[] = [];
	const runtime = {
		taskId: 20,
		conversationId: 1,
		now: () => 1_000_000,
		conversation: async () => ({ admit: async (_tx: unknown, draft: unknown) => admitted.push(draft) }),
		commit: async (change: (tx: unknown) => Promise<unknown>) => {
			committed.push(await change({ doc: async () => doc }));
		},
	};
	await HeartbeatTask.definition.phases.first(
		{
			input: { heartbeat: 1, intervalSeconds: 300, message: "m", startedAt: 1_000_000 },
			state: { status: "running", checkpoint: { phase: "first", tick: 1 } },
		} as never,
		runtime as never,
		{} as never,
	);
	assert.equal(admitted.length, 0, "no ping at the start: the pi CLI's setInterval pings after one interval");
	assert.deepEqual(committed.at(-1), { status: "sleeping", until: 1_300_000, checkpoint: { phase: "tick", tick: 1 } });
});

test("row 5b: the first wait is one whole interval on the harness's clock", async () => {
	const doc = { heartbeat: { id: 1, intervalSeconds: 300, message: "m", tick: 0, startedAt: 1_000_000, task: "20" } };
	const committed: unknown[] = [];
	const admitted: unknown[] = [];
	const runtime = {
		taskId: 20,
		conversationId: 1,
		// the harness's clock 4 s in. The wait counts from HERE, because a wait computed across two
		// clocks (the tool's api.now() and the harness's) came out short: a 20 s interval pinged
		// after 11 s, measured in the sandbox the same day.
		now: () => 1_004_000,
		conversation: async () => ({ admit: async (_tx: unknown, draft: unknown) => admitted.push(draft) }),
		commit: async (change: (tx: unknown) => Promise<unknown>) => {
			committed.push(await change({ doc: async () => doc }));
		},
	};
	await HeartbeatTask.definition.phases.first(
		{
			input: { heartbeat: 1, intervalSeconds: 300, message: "m", startedAt: 1_000_000 },
			state: { status: "running", checkpoint: { phase: "first", tick: 1 } },
		} as never,
		runtime as never,
		{} as never,
	);
	assert.equal(admitted.length, 0, "still no ping: the first interval is not over");
	assert.deepEqual(committed.at(-1), { status: "sleeping", until: 1_304_000, checkpoint: { phase: "tick", tick: 1 } });
});

test("row 6: the visible words are the pi CLI's (start, status, stop, no heartbeat)", async () => {
	const { heartbeatTool } = await import("../../pc/tools.ts");
	const held = {
		heartbeat: { id: 3, intervalSeconds: 300, message: "check", tick: 4, startedAt: 0, task: "20" },
		heartbeats: 3,
		timers: { "timer-1": { dueAt: 5, seconds: 5, message: "hi", task: "9" } },
	};
	const harness = {
		durable: {
			conversation: async () => ({ id: 1 }),
			snapshot: async () => held,
			abortTask: async () => undefined,
		},
	};
	const tool = heartbeatTool(() => harness as never);
	const text = async (args: unknown) => {
		const answer = (await tool.execute(args as never, apiOver({ timers: {} }, []) as never, {} as never)) as { output: Array<{ text: string }> };
		return answer.output[0].text;
	};
	assert.equal(
		await text({ action: "status" }),
		'Heartbeat #3 active — every 300s, 4 ticks so far. Message: "check"',
	);
	assert.equal((await text({ action: "start", interval_seconds: 300, message: "check" })).startsWith("Heartbeat #4 started — pinging every 300s. Message: \"check\"."), true);
	assert.equal(await text({ action: "stop" }), "Heartbeat #3 stopped after 4 ticks.");
	const quiet = {
		durable: {
			conversation: async () => ({ id: 1 }),
			snapshot: async () => ({ timers: { "timer-1": held.timers["timer-1"] } }),
			abortTask: async () => undefined,
		},
	};
	const quietTool = heartbeatTool(() => quiet as never);
	const quietAnswer = (await quietTool.execute({ action: "status" }, apiOver({ timers: {} }, []) as never, {} as never)) as {
		output: Array<{ text: string }>;
	};
	assert.equal(quietAnswer.output[0].text, "No heartbeat active. Active timers: timer-1.");
});

/** A harness with one conversation. A task ends only as marked: what a cancel leaves in the document is its own doing. */
function durableOver(doc: { timers: Record<string, unknown>; heartbeat?: unknown }) {
	const stopped: string[] = [];
	return {
		stopped,
		durable: {
			// The one conversation this fake has; any other number is not this chat's (#11534).
			conversation: async (id: number) => (id === 1 ? { id } : undefined),
			snapshot: async () => doc,
			commit: async (change: (tx: unknown) => Promise<unknown>) => change({ doc: async () => doc }),
			abortTask: async (task: string) => {
				stopped.push(task);
				return "terminal";
			},
		} as never,
	};
}

const ARMED = {
	timers: { "deploy": { dueAt: 90_000, seconds: 80, message: "look at the deploy", task: "9" } },
	heartbeat: { id: 3, intervalSeconds: 60, message: "check", tick: 2, startedAt: 0, nextAt: 180_000, task: "20" },
};

test("the page is told what is armed, on the worker's clock", async () => {
	const { listArmed } = await import("../../pc/armed.ts");
	assert.deepEqual(await listArmed(durableOver(ARMED).durable, 1 as never, 30_000, {} as never), {
		now: 30_000,
		timers: [{ id: "deploy", dueAt: 90_000, message: "look at the deploy" }],
		heartbeat: { id: 3, intervalSeconds: 60, message: "check", tick: 2, nextAt: 180_000 },
	});
	const { nextAt: _, ...older } = ARMED.heartbeat;
	const answer = await listArmed(durableOver({ timers: {}, heartbeat: older }).durable, 1 as never, 130_000, {} as never);
	assert.equal(answer.heartbeat?.nextAt, 180_000, "a heartbeat from before nextAt was kept counts whole intervals");
	assert.deepEqual(await listArmed(durableOver({ timers: {} }).durable, 1 as never, 5, {} as never), { now: 5, timers: [] });
});

test("a conversation that is not this chat's is answered as one with nothing armed (#11534)", async () => {
	const { listArmed, cancelArmed } = await import("../../pc/armed.ts");
	const doc = structuredClone(ARMED);
	const { durable, stopped } = durableOver(doc);
	assert.deepEqual(await listArmed(durable, 7 as never, 5, {} as never), { now: 5, timers: [] });
	assert.equal(await cancelArmed(durable, 7 as never, { kind: "timer", id: "deploy" }, {} as never), "No timer with ID [deploy] found.");
	assert.deepEqual(stopped, [], "nothing of this chat's was stopped by a key that names nothing here");
	assert.deepEqual(Object.keys(doc.timers), ["deploy"], "the record stands");
});

test("a person's cancel takes the record away, stops the task, and answers in the CLI's words", async () => {
	const { cancelArmed } = await import("../../pc/armed.ts");
	const press = async (kind: "timer" | "heartbeat" | "all", id = "") => {
		const doc = structuredClone(ARMED);
		const { durable, stopped } = durableOver(doc);
		const answer = await cancelArmed(durable, 1 as never, { kind, id }, {} as never);
		return [answer, stopped, Object.keys(doc.timers), doc.heartbeat?.id];
	};
	assert.deepEqual(await press("timer", "deploy"), ["Timer [deploy] cancelled.", ["9"], [], 3]);
	assert.deepEqual(await press("timer", "toString"), ["No timer with ID [toString] found.", [], ["deploy"], 3]);
	assert.deepEqual(await press("heartbeat"), ["Heartbeat #3 stopped.", ["20"], ["deploy"], undefined]);
	assert.deepEqual(await press("all"), ["All timers and heartbeats cancelled.", ["20", "9"], [], undefined]);
});
