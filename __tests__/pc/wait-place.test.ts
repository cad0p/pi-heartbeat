// The longest wait in an app: the project's own background-work.json counts only where pc-subagents answers its text.
import assert from "node:assert/strict";
import { afterEach, expect, test } from "vitest";
import { waitPlace } from "../../pc/wait-place.ts";
import { waitRefusal } from "../../src/wait-limit.ts";

const FOLDER_FILE = Symbol.for("pc.subagents.project-file");
const shared = globalThis as Record<symbol, unknown>;
afterEach(() => {
	delete shared[FOLDER_FILE];
});

const call = {
	conversationId: 7,
	agent: async () => ({ model: { provider: "p", modelId: "m" } }),
	// No lifetime of its prompt cache is known, so the setting decides.
	models: { getModel: () => ({ id: "m" }) },
};
const refusal = async (seconds: number) =>
	waitRefusal("timer", seconds, await waitPlace(call, undefined, "/no/such/agent"));

test("the project's longest wait counts once somebody answers for it", async () => {
	const without = await refusal(3600);
	expect(without).toContain("30 minutes");
	expect(without).toContain("/no/such/agent/background-work.json");

	const asked: unknown[] = [];
	let text: string | undefined = '{ "maxBackgroundWait": 90 }';
	shared[FOLDER_FILE] = async (...args: unknown[]) => {
		asked.push(args.slice(0, 2));
		return text;
	};
	assert.equal(await refusal(3600), undefined);
	expect(await refusal(6000)).toContain("the project's `.pi/` or `/no/such/agent`");
	assert.deepEqual(asked[0], ["7", "background-work.json"]);

	// Not allowed, or a broken file: as without it.
	text = undefined;
	assert.equal(await refusal(3600), without);
	text = "{";
	expect(await refusal(3600)).toContain("30 minutes");
});
