import type { AssistantMessage, Message, Tool } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	buildOptimizerContext,
	collectActiveTools,
	extractAssistantText,
	OPTIMIZED_CLOSE,
	OPTIMIZED_OPEN,
	OPTIMIZER_SYSTEM_PROMPT,
	parseOptimizedInstruction,
} from "../src/prompt.ts";

const userMessage: Message = {
	role: "user",
	content: [{ type: "text", text: "previous question" }],
	timestamp: 1,
};
const assistantMessage: Message = {
	role: "assistant",
	content: [{ type: "text", text: "previous answer" }],
	api: "openai-completions",
	provider: "test",
	model: "test-model",
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: 2,
};

const tools: Tool[] = [
	{ name: "read", description: "Read a file", parameters: { type: "object", properties: {} } },
	{ name: "bash", description: "Run a command", parameters: { type: "object", properties: {} } },
];

describe("buildOptimizerContext", () => {
	it("keeps the existing system prompt, messages and tools as the prefix", () => {
		const context = buildOptimizerContext({
			systemPrompt: "main system prompt",
			messages: [userMessage, assistantMessage],
			tools,
			draft: "fix the test",
		});

		expect(context.systemPrompt).toBe("main system prompt");
		expect(context.tools).toEqual(tools);
		expect(context.messages.slice(0, 2)).toEqual([userMessage, assistantMessage]);
		expect(context.messages).toHaveLength(4);

		const optimizerSystem = context.messages[2];
		expect(optimizerSystem.role).toBe("system");
		if (optimizerSystem.role === "system") {
			expect(optimizerSystem.content).toBe(OPTIMIZER_SYSTEM_PROMPT);
		}

		const draftMessage = context.messages[3];
		expect(draftMessage.role).toBe("user");
		if (draftMessage.role === "user" && Array.isArray(draftMessage.content)) {
			const text = draftMessage.content.map((block) => (block.type === "text" ? block.text : "")).join("");
			expect(text).toContain("<draft>\nfix the test\n</draft>");
			expect(text).toContain(OPTIMIZED_OPEN);
			expect(text).toContain(OPTIMIZED_CLOSE);
		}
	});

	it("omits tools when there are none", () => {
		const context = buildOptimizerContext({
			systemPrompt: "main system prompt",
			messages: [],
			tools: [],
			draft: "hello",
		});
		expect(context.tools).toBeUndefined();
		expect(context.messages).toHaveLength(2);
	});
});

describe("collectActiveTools", () => {
	it("returns active tools in active order and skips unknown names", () => {
		const pi = {
			getActiveTools: () => ["bash", "missing", "read"],
			getAllTools: () => [
				{ name: "read", description: "Read a file", parameters: { type: "object" } },
				{ name: "bash", description: "Run a command", parameters: { type: "object" } },
			],
		} as unknown as ExtensionAPI;

		expect(collectActiveTools(pi)).toEqual([
			{ name: "bash", description: "Run a command", parameters: { type: "object" } },
			{ name: "read", description: "Read a file", parameters: { type: "object" } },
		]);
	});
});

describe("parseOptimizedInstruction", () => {
	it("extracts the content inside the optimizer tags", () => {
		const raw = `Here is the result:\n${OPTIMIZED_OPEN}\nDo the thing.\n${OPTIMIZED_CLOSE}\nThanks.`;
		expect(parseOptimizedInstruction(raw)).toBe("Do the thing.");
	});

	it("preserves code fences inside the optimizer tags", () => {
		const raw = `${OPTIMIZED_OPEN}\n\`\`\`ts\nconst x = 1;\n\`\`\`\n${OPTIMIZED_CLOSE}`;
		expect(parseOptimizedInstruction(raw)).toBe("```ts\nconst x = 1;\n```");
	});

	it("falls back to stripping one outer code fence", () => {
		expect(parseOptimizedInstruction("```text\nrewritten\n```")).toBe("rewritten");
	});

	it("returns plain trimmed text when no wrapper is present", () => {
		expect(parseOptimizedInstruction("  rewritten  ")).toBe("rewritten");
	});
});

describe("extractAssistantText", () => {
	it("joins text blocks and ignores thinking blocks", () => {
		const message = {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "hidden" },
				{ type: "text", text: "first" },
				{ type: "text", text: "second" },
			],
		} as unknown as AssistantMessage;
		expect(extractAssistantText(message)).toBe("first\nsecond");
	});
});
