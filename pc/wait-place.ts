import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { WaitPlace } from "./wait-limit.ts";

/** What a tool call offers of the agent that makes it, in Pi Roam and in bb. */
interface ToolCall<Context> {
	readonly conversationId: unknown;
	agent(context: Context): Promise<{ readonly model?: { readonly provider: string; readonly modelId: string } }>;
	readonly models: { getModel(provider: string, id: string): WaitPlace["model"] };
}

/**
 * Answered by pc-subagents, in Pi Roam on a piercloud: the text of a settings file in the `.pi` of the chat's folder;
 * undefined when there is none, or the person hasn't let that folder bring settings. Nobody answers it anywhere else.
 */
const FOLDER_FILE = Symbol.for("pc.subagents.project-file");
type FolderFile = (conversation: string, name: string, context: unknown) => Promise<string | undefined>;

const POLICY = "background-work.json";

/**
 * What the longest wait is worked out from: the model this agent runs on, the person's own pi files, and the project's
 * own file where somebody answers for it. This process never opens the project's: it may not even see that folder.
 */
export async function waitPlace<Context>(call: ToolCall<Context>, context: Context, agentDir: string): Promise<WaitPlace> {
	const { model } = await call.agent(context);
	const place = { cwd: agentDir, agentDir, model: model && call.models.getModel(model.provider, model.modelId) };
	const ask = (globalThis as { [FOLDER_FILE]?: FolderFile })[FOLDER_FILE];
	const text = await ask?.(String(call.conversationId), POLICY, context);
	if (text === undefined) return place;
	const project = join(place.cwd, ".pi", POLICY);
	return {
		...place,
		readFile: (path) => (path === project ? text : existsSync(path) ? readFileSync(path, "utf8") : null),
	};
}
