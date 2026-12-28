import type { WaitPlace } from "./wait-limit.ts";

/** What a tool call offers of the agent that makes it, in Pi Roam and in bb. */
interface ToolCall<Context> {
	agent(context: Context): Promise<{ readonly model?: { readonly provider: string; readonly modelId: string } }>;
	readonly models: { getModel(provider: string, id: string): WaitPlace["model"] };
}

/**
 * What the longest wait is worked out from: the model this agent runs on, and the person's own pi files. A project's
 * `.pi/` doesn't count: neither app asks a person whether they trust the folder.
 */
export async function waitPlace<Context>(call: ToolCall<Context>, context: Context, agentDir: string): Promise<WaitPlace> {
	const { model } = await call.agent(context);
	return { cwd: agentDir, agentDir, model: model && call.models.getModel(model.provider, model.modelId) };
}
