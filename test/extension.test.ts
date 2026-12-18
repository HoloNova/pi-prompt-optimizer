import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Context, Message, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import promptOptimizerExtension from "../index.ts";
import { OPTIMIZED_CLOSE, OPTIMIZED_OPEN } from "../src/prompt.ts";

const currentModel = {
	provider: "test",
	id: "current-model",
} as unknown as Model<any>;

const otherModel = {
	provider: "other",
	id: "other-model",
} as unknown as Model<any>;

const sessionMessages: Message[] = [
	{
		role: "user",
		content: [{ type: "text", text: "previous request" }],
		timestamp: 1,
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "previous response" }],
		api: "openai-completions",
		provider: "test",
		model: "current-model",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 2,
	},
];

function assistantResponse(text: string, overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "test",
		model: "current-model",
		usage: {
			input: 100,
			output: 20,
			cacheRead: 80,
			cacheWrite: 0,
			totalTokens: 120,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
		...overrides,
	} as AssistantMessage;
}

interface HarnessOptions {
	editorText?: string;
	idle?: boolean;
	selectResult?: string;
	confirmResult?: boolean;
	streamResult?: AssistantMessage;
	streamPromise?: Promise<AssistantMessage>;
	availableModels?: Model<any>[];
	sessionEntries?: unknown[];
}

function createHarness(options: HarnessOptions = {}) {
	const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
	const events = new Map<string, Array<(...args: any[]) => unknown>>();
	const usageRecords: unknown[] = [];
	const pi = {
		registerCommand(name: string, command: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) {
			commands.set(name, command);
		},
		on(event: string, handler: (...args: any[]) => unknown) {
			const list = events.get(event) ?? [];
			list.push(handler);
			events.set(event, list);
		},
		getActiveTools: () => ["read", "bash"],
		getAllTools: () => [
			{ name: "read", description: "Read a file", parameters: { type: "object" } },
			{ name: "bash", description: "Run a command", parameters: { type: "object" } },
		],
		appendUsage: (record: unknown) => usageRecords.push(record),
	} as unknown as ExtensionAPI;

	promptOptimizerExtension(pi);
	const optimize = commands.get("optimize")?.handler;
	const optimizeModel = commands.get("optimize-model")?.handler;
	if (!optimize || !optimizeModel) throw new Error("commands were not registered");

	let editorText = options.editorText ?? "";
	const history: string[] = [];
	const editorWrites: string[] = [];
	const notifications: Array<{ message: string; type?: string }> = [];
	const confirms: Array<{ title: string; message: string }> = [];
	const statuses: Array<string | undefined> = [];
	let streamCalls: Array<{ model: Model<any>; context: Context; options: Record<string, unknown> }> = [];
	let currentEditor: { addToHistory?: (text: string) => void } | undefined;

	const ctx = {
		mode: "tui",
		cwd: "/tmp",
		hasUI: true,
		model: currentModel,
		isIdle: () => options.idle ?? true,
		getSystemPrompt: () => "MAIN SYSTEM PROMPT",
		sessionManager: {
			getSessionId: () => "session-1",
			buildContextEntries: () => options.sessionEntries ?? [],
			buildSessionProjection: () => ({
				messages: sessionMessages,
				thinkingLevel: "medium",
				model: { provider: "test", modelId: "current-model" },
				entries: [],
			}),
		},
		modelRegistry: {
			find: (provider: string, id: string) => {
				for (const model of [currentModel, otherModel]) {
					if (model.provider === provider && model.id === id) return model;
				}
				return undefined;
			},
			getAvailable: () => options.availableModels ?? [otherModel, currentModel],
			streamSimple: (model: Model<any>, context: Context, streamOptions: Record<string, unknown>) => {
				streamCalls.push({ model, context, options: streamOptions });
				const result = options.streamPromise ?? Promise.resolve(options.streamResult ?? assistantResponse("unused"));
				return { result: () => result };
			},
		},
		ui: (() => {
			const editor = {
				addToHistory: (text: string) => {
					const trimmed = text.trim();
					if (!trimmed) return;
					const existing = history.indexOf(trimmed);
					if (existing !== -1) history.splice(existing, 1);
					history.unshift(trimmed);
				},
				getText: () => editorText,
				setText: (text: string) => {
					editorText = text;
				},
				handleInput: () => {},
			};
			const previousFactory = () => editor;
			let currentFactory: any = previousFactory;
			return {
				notify: (message: string, type?: string) => notifications.push({ message, type }),
				setStatus: (_key: string, text: string | undefined) => statuses.push(text),
				getEditorText: () => editorText,
				setEditorText: (text: string) => {
					editorText = text;
					editorWrites.push(text);
				},
				getEditorComponent: () => currentFactory,
				setEditorComponent: (factory: any) => {
					currentFactory = factory;
					if (factory) currentEditor = factory({}, {}, {});
				},
				select: async () => options.selectResult,
				confirm: async (title: string, message: string) => {
					confirms.push({ title, message });
					return options.confirmResult ?? false;
				},
			};
		})(),
	} as unknown as ExtensionCommandContext;

	for (const handler of events.get("session_start") ?? []) {
		handler({}, ctx);
	}

	return {
		optimize,
		optimizeModel,
		ctx,
		events,
		usageRecords,
		notifications,
		confirms,
		statuses,
		editorWrites,
		getHistory: () => history,
		submitHistoryText: (text: string) => currentEditor?.addToHistory?.(text),
		getEditorText: () => editorText,
		setEditorText: (text: string) => {
			editorText = text;
		},
		getStreamCalls: () => streamCalls,
	};
}

let agentDir: string;
let previousAgentDir: string | undefined;

beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "pi-prompt-optimizer-"));
	previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
	if (previousAgentDir === undefined) {
		delete process.env.PI_CODING_AGENT_DIR;
	} else {
		process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	}
	rmSync(agentDir, { recursive: true, force: true });
});

describe("editor history filtering", () => {
	it("stores only the draft when /optimize is submitted", () => {
		const harness = createHarness();
		harness.submitHistoryText("/optimize 修复这个 bug");
		expect(harness.getHistory()).toEqual(["修复这个 bug"]);

		harness.submitHistoryText("/optimize");
		harness.submitHistoryText("/optimize   ");
		harness.submitHistoryText("/optimize-model");
		expect(harness.getHistory()).toEqual(["/optimize-model", "修复这个 bug"]);
	});

	it("keeps a draft that itself starts with /optimize", () => {
		const harness = createHarness();
		harness.submitHistoryText("/optimize /optimize foo");
		expect(harness.getHistory()).toEqual(["/optimize foo"]);
	});
});

describe("/optimize", () => {
	it("repopulates editor history from the restored session context", () => {
		const harness = createHarness({
			sessionEntries: [
				{
					type: "message",
					id: "entry-1",
					parentId: null,
					timestamp: 1,
					message: sessionMessages[0],
				},
			],
			streamResult: assistantResponse(`${OPTIMIZED_OPEN}\noptimized\n${OPTIMIZED_CLOSE}`),
		});

		expect(harness.getHistory()).toEqual(["previous request"]);
		return harness.optimize("fix it", harness.ctx).then(() => {
			expect(harness.getHistory()).toEqual(["fix it", "previous request"]);
		});
	});

	it("sends the session prefix, appends the draft and fills the optimized text", async () => {
		const optimized = "请修复测试并运行 npm test。";
		const harness = createHarness({
			streamResult: assistantResponse(`${OPTIMIZED_OPEN}\n${optimized}\n${OPTIMIZED_CLOSE}`),
		});
		harness.submitHistoryText("/optimize 修复测试");

		await harness.optimize("  修复测试  ", harness.ctx);

		expect(harness.getStreamCalls()).toHaveLength(1);
		const call = harness.getStreamCalls()[0];
		expect(call.model).toBe(currentModel);
		expect(call.context.systemPrompt).toBe("MAIN SYSTEM PROMPT");
		expect(call.context.messages.slice(0, 2)).toEqual(sessionMessages);
		expect(call.context.messages).toHaveLength(4);
		expect(call.context.messages[2].role).toBe("system");
		expect(call.context.messages[3].role).toBe("user");
		expect(call.context.tools).toEqual([
			{ name: "read", description: "Read a file", parameters: { type: "object" } },
			{ name: "bash", description: "Run a command", parameters: { type: "object" } },
		]);
		expect(call.options.sessionId).toBe("session-1");
		expect(call.options.disableContinuation).toBe(true);
		expect(call.options.toolChoice).toBe("none");
		expect(call.options.cacheRetention).toBeUndefined();

		expect(harness.editorWrites).toEqual(["修复测试", optimized]);
		expect(harness.getEditorText()).toBe(optimized);
		expect(harness.getHistory()).toEqual(["修复测试"]);
		expect(harness.notifications.some((n) => n.message.includes("按上键"))).toBe(true);
		expect(harness.usageRecords).toEqual([
			expect.objectContaining({
				kind: "prompt-optimizer",
				provider: "test",
				model: "current-model",
			}),
		]);
		expect(harness.statuses.at(-1)).toBeUndefined();
	});

	it("does not overwrite text typed while the request is in flight", async () => {
		let resolveResponse!: (value: AssistantMessage) => void;
		const streamPromise = new Promise<AssistantMessage>((resolve) => {
			resolveResponse = resolve;
		});
		const harness = createHarness({ streamPromise });

		const pending = harness.optimize("fix it", harness.ctx);
		expect(harness.getStreamCalls()).toHaveLength(1);
		harness.setEditorText("new typing");
		resolveResponse(assistantResponse(`${OPTIMIZED_OPEN}\nrewritten\n${OPTIMIZED_CLOSE}`));
		await pending;

		expect(harness.getEditorText()).toBe("new typing");
		expect(harness.editorWrites).toEqual([]);
		expect(harness.getHistory()).toEqual([]);
		expect(harness.notifications.some((n) => n.message.includes("未覆盖"))).toBe(true);
	});

	it("restores the draft when the request fails", async () => {
		const harness = createHarness({
			streamResult: assistantResponse("", { stopReason: "error", errorMessage: "backend failed" }),
		});

		await harness.optimize("keep this draft", harness.ctx);

		expect(harness.getEditorText()).toBe("keep this draft");
		expect(harness.getHistory()).toEqual([]);
		expect(harness.notifications.some((n) => n.type === "error" && n.message.includes("backend failed"))).toBe(true);
	});

	it("falls back to the current session model when the config is invalid", async () => {
		writeFileSync(join(agentDir, "prompt-optimizer.json"), "{not json", "utf-8");
		const harness = createHarness({
			streamResult: assistantResponse(`${OPTIMIZED_OPEN}\nrewritten\n${OPTIMIZED_CLOSE}`),
		});

		await harness.optimize("fix it", harness.ctx);

		expect(harness.getStreamCalls()[0].model).toBe(currentModel);
		expect(harness.getEditorText()).toBe("rewritten");
		expect(harness.getHistory()).toEqual(["fix it"]);
	});

	it("rejects empty drafts and busy sessions before calling the model", async () => {
		const emptyHarness = createHarness();
		await emptyHarness.optimize("   ", emptyHarness.ctx);
		expect(emptyHarness.getStreamCalls()).toHaveLength(0);
		expect(emptyHarness.notifications.at(-1)?.message).toContain("用法");

		const busyHarness = createHarness({ idle: false });
		await busyHarness.optimize("fix it", busyHarness.ctx);
		expect(busyHarness.getStreamCalls()).toHaveLength(0);
		expect(busyHarness.notifications.at(-1)?.message).toContain("尚未结束");
	});
});

describe("/optimize-model", () => {
	it("warns before switching to a non-current model and persists after confirmation", async () => {
		const cancelled = createHarness({ selectResult: "other/other-model", confirmResult: false });
		await cancelled.optimizeModel("", cancelled.ctx);
		expect(cancelled.confirms.at(-1)?.message).toContain("无法复用当前会话缓存");
		expect(() => readFileSync(join(agentDir, "prompt-optimizer.json"), "utf-8")).toThrow();

		const confirmed = createHarness({ selectResult: "other/other-model", confirmResult: true });
		await confirmed.optimizeModel("", confirmed.ctx);
		const saved = JSON.parse(readFileSync(join(agentDir, "prompt-optimizer.json"), "utf-8"));
		expect(saved).toEqual({ model: { provider: "other", id: "other-model" } });

		await confirmed.optimize("fix it", confirmed.ctx);
		const call = confirmed.getStreamCalls()[0];
		expect(call.model).toBe(otherModel);
		expect(confirmed.usageRecords).toEqual([
			expect.objectContaining({
				note: "configured model",
				provider: "other",
				model: "other-model",
			}),
		]);
	});

	it("can return to following the current session model", async () => {
		const harness = createHarness({ selectResult: `跟随当前会话模型（推荐，命中缓存） — test/current-model` });
		await harness.optimizeModel("", harness.ctx);
		const saved = JSON.parse(readFileSync(join(agentDir, "prompt-optimizer.json"), "utf-8"));
		expect(saved).toEqual({ model: null });
		expect(harness.notifications.at(-1)?.message).toContain("跟随当前会话模型");
	});
});
