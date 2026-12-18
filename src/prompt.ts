import type { AssistantMessage, Context, Message, SystemMessage, Tool, UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const OPTIMIZED_OPEN = "<optimized_instruction>";
export const OPTIMIZED_CLOSE = "</optimized_instruction>";

export const OPTIMIZER_SYSTEM_PROMPT = `You are a prompt optimization assistant for a coding agent. The conversation above is the current session context. You are NOT the coding agent for this request: do not continue the conversation, do not perform the task, and do not call tools.

Rewrite the user's draft instruction into the next instruction for the coding agent. Rules:
- Preserve the user's intent, scope, constraints, and language.
- Use the conversation context to resolve references and make the instruction specific.
- Remove ambiguity and redundancy. Structure it with clear steps or acceptance criteria when useful.
- Do not invent requirements, facts, paths, commands, decisions, or results.
- Keep code, paths, identifiers, commands, and quoted text exact.
- If the draft is already clear, keep it unchanged.

Output only the rewritten instruction wrapped exactly as:
${OPTIMIZED_OPEN}
...
${OPTIMIZED_CLOSE}
Do not add any text outside these tags.`;

export interface OptimizerRequestInput {
	systemPrompt: string;
	messages: Message[];
	tools: Tool[];
	draft: string;
}

/**
 * Keep the main request's prefix untouched so providers can reuse its prompt cache.
 * The optimizer instructions and draft are appended after the current context.
 */
export function buildOptimizerContext(input: OptimizerRequestInput): Context {
	const timestamp = Date.now();
	const optimizerSystem: SystemMessage = {
		role: "system",
		content: OPTIMIZER_SYSTEM_PROMPT,
		timestamp,
	};
	const draftMessage: UserMessage = {
		role: "user",
		content: [
			{
				type: "text",
				text: `Rewrite the <draft> below into the next instruction for the coding agent. Follow the optimizer rules above and output only ${OPTIMIZED_OPEN}...${OPTIMIZED_CLOSE}.\n\n<draft>\n${input.draft}\n</draft>`,
			},
		],
		timestamp,
	};

	return {
		systemPrompt: input.systemPrompt,
		messages: [...input.messages, optimizerSystem, draftMessage],
		tools: input.tools.length > 0 ? input.tools : undefined,
	};
}

export function collectActiveTools(pi: ExtensionAPI): Tool[] {
	const allTools = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
	const tools: Tool[] = [];
	for (const name of pi.getActiveTools()) {
		const info = allTools.get(name);
		if (!info) continue;
		tools.push({
			name: info.name,
			description: info.description,
			parameters: info.parameters,
		});
	}
	return tools;
}

export function extractAssistantText(message: AssistantMessage): string {
	return message.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n")
		.trim();
}

export function parseOptimizedInstruction(raw: string): string {
	const trimmed = raw.trim();
	const start = trimmed.indexOf(OPTIMIZED_OPEN);
	const end = trimmed.lastIndexOf(OPTIMIZED_CLOSE);
	if (start !== -1 && end > start + OPTIMIZED_OPEN.length) {
		return trimmed.slice(start + OPTIMIZED_OPEN.length, end).trim();
	}

	const fenced = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
	if (fenced) return fenced[1].trim();

	return trimmed;
}
