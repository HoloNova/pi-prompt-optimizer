import type { Model } from "@earendil-works/pi-ai";
import {
	convertToLlm,
	CustomEditor,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import { loadOptimizerConfig, saveOptimizerConfig } from "./src/config.ts";
import { extractOptimizeHistoryText } from "./src/history.ts";
import { buildOptimizerContext, collectActiveTools, extractAssistantText, parseOptimizedInstruction } from "./src/prompt.ts";

const STATUS_KEY = "prompt-optimizer";
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_TOKENS = 4096;

interface ActiveRequest {
	controller: AbortController;
	sessionId: string;
}

type EditorFactory = NonNullable<Parameters<ExtensionContext["ui"]["setEditorComponent"]>[0]>;

function isSameModel(a: { provider: string; id: string } | undefined, b: { provider: string; id: string } | undefined): boolean {
	return !!a && !!b && a.provider === b.provider && a.id === b.id;
}

function safeSetStatus(ctx: ExtensionContext, text: string | undefined): void {
	try {
		ctx.ui.setStatus(STATUS_KEY, text);
	} catch {
		// The context can become stale if the session is replaced while a request is in flight.
	}
}

function safeNotify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error"): void {
	try {
		ctx.ui.notify(message, type);
	} catch {
		// Ignore notifications on stale contexts.
	}
}

function tryRestoreDraft(ctx: ExtensionCommandContext, draft: string, sessionId: string): void {
	try {
		if (ctx.sessionManager.getSessionId() !== sessionId) return;
		if (ctx.ui.getEditorText().length > 0) return;
		ctx.ui.setEditorText(draft);
	} catch {
		// Ignore stale contexts and failed editor updates.
	}
}

export default function promptOptimizerExtension(pi: ExtensionAPI) {
	let activeRequest: ActiveRequest | undefined;
	let addHistoryEntry: ((text: string) => void) | undefined;
	let installedEditorFactory: EditorFactory | undefined;

	function populateHistoryFromSession(ctx: ExtensionContext): void {
		if (!addHistoryEntry) return;
		try {
			for (const entry of ctx.sessionManager.buildContextEntries()) {
				for (const message of sessionEntryToContextMessages(entry)) {
					if (message.role !== "user") continue;
					const text =
						typeof message.content === "string"
							? message.content
							: message.content
									.filter((block): block is { type: "text"; text: string } => block.type === "text")
									.map((block) => block.text)
									.join("");
					if (text) addHistoryEntry(text);
				}
			}
		} catch {
			// History reconstruction is best-effort; the editor still works without it.
		}
	}

	function ensureEditorAccess(ctx: ExtensionContext): void {
		if (ctx.mode !== "tui") return;
		const previous = ctx.ui.getEditorComponent();
		if (previous && previous === installedEditorFactory) return;

		const factory: EditorFactory = (tui, theme, keybindings) => {
			const editor = previous ? previous(tui, theme, keybindings) : new CustomEditor(tui, theme, keybindings);
			const originalAddToHistory = editor.addToHistory?.bind(editor);
			addHistoryEntry = originalAddToHistory;
			if (originalAddToHistory) {
				try {
					editor.addToHistory = (text: string) => {
						const optimizedDraft = extractOptimizeHistoryText(text);
						if (optimizedDraft === undefined) {
							originalAddToHistory(text);
						} else if (optimizedDraft.length > 0) {
							originalAddToHistory(optimizedDraft);
						}
					};
				} catch {
					// If the editor rejects monkey-patching, keep normal history behavior.
				}
			}
			return editor;
		};
		installedEditorFactory = factory;
		ctx.ui.setEditorComponent(factory);
		// Replacing the editor does not copy history. Rebuild it from the active
		// session so restored history survives session switches and resumes.
		populateHistoryFromSession(ctx);
	}

	pi.on("input", (_event, ctx) => {
		if (activeRequest) {
			activeRequest.controller.abort();
			activeRequest = undefined;
			safeSetStatus(ctx, undefined);
		}
		return { action: "continue" };
	});
	pi.on("session_start", (_event, ctx) => {
		if (activeRequest) {
			activeRequest.controller.abort();
			activeRequest = undefined;
			safeSetStatus(ctx, undefined);
		}
		ensureEditorAccess(ctx);
	});
	pi.on("session_shutdown", () => {
		activeRequest?.controller.abort();
		activeRequest = undefined;
	});

	pi.registerCommand("optimize", {
		description: "优化下一条指令：/optimize <待优化指令>",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("指令优化仅支持交互式 TUI 模式。", "error");
				return;
			}

			const draft = (args ?? "").trim();
			if (!draft) {
				ctx.ui.notify("用法：/optimize <待优化指令>", "warning");
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify("当前回复尚未结束，请稍后再优化。", "warning");
				return;
			}
			if (activeRequest) {
				ctx.ui.notify("已有优化请求进行中，请稍候。", "warning");
				return;
			}

			const config = loadOptimizerConfig();
			let model: Model<any> | undefined = ctx.model;
			let isCurrentModel = true;

			if (config.model) {
				const pinned = ctx.modelRegistry.find(config.model.provider, config.model.id);
				if (pinned) {
					model = pinned;
					isCurrentModel = isSameModel(pinned, ctx.model);
				} else {
					ctx.ui.notify(
						`已配置的优化模型 ${config.model.provider}/${config.model.id} 不可用，回退到当前会话模型。`,
						"warning",
					);
				}
			}

			if (!model) {
				ctx.ui.notify("没有可用的模型，请先选择模型。", "error");
				return;
			}

			const sessionId = ctx.sessionManager.getSessionId();
			const controller = new AbortController();
			let timedOut = false;
			const timeoutHandle = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, REQUEST_TIMEOUT_MS);
			const request: ActiveRequest = { controller, sessionId };
			activeRequest = request;
			safeSetStatus(ctx, `优化指令中…（${model.provider}/${model.id}）`);

			try {
				const messages = convertToLlm(ctx.sessionManager.buildSessionProjection().messages);
				const tools = collectActiveTools(pi);
				const context = buildOptimizerContext({
					systemPrompt: ctx.getSystemPrompt(),
					messages,
					tools,
					draft,
				});

				const response = await ctx.modelRegistry
					.streamSimple(model, context, {
						signal: controller.signal,
						sessionId,
						disableContinuation: true,
						toolChoice: "none",
						maxTokens: Math.min(MAX_OUTPUT_TOKENS, model.maxTokens || MAX_OUTPUT_TOKENS),
					})
					.result();

				if (activeRequest !== request) return;

				if (response.usage) {
					try {
						pi.appendUsage({
							kind: "prompt-optimizer",
							provider: model.provider,
							model: model.id,
							usage: response.usage,
							note: isCurrentModel ? "current session model" : "configured model",
						});
					} catch {
						// Usage accounting must not fail the optimization itself.
					}
				}

				if (response.stopReason === "aborted" || controller.signal.aborted) {
					throw new Error(timedOut ? "优化请求超时" : "优化请求已取消");
				}
				if (response.stopReason !== "stop") {
					throw new Error(response.errorMessage || `优化请求未正常结束（${response.stopReason}）`);
				}

				const optimized = parseOptimizedInstruction(extractAssistantText(response));
				if (!optimized) throw new Error("优化结果为空");

				if (ctx.sessionManager.getSessionId() !== sessionId) return;

				if (ctx.ui.getEditorText().length > 0) {
					ctx.ui.notify("输入框已有内容，优化结果未覆盖；请重新运行 /optimize。", "warning");
					return;
				}

				// Seed the editor's undo stack with the original draft before replacing it.
				// Also put the draft at the top of editor history so Up/Down switches between
				// the optimized prompt (current draft) and the original prompt normally.
				let addedToHistory = false;
				ctx.ui.setEditorText(draft);
				if (optimized !== draft) {
					if (addHistoryEntry) {
						try {
							addHistoryEntry(draft);
							addedToHistory = true;
						} catch {
							// Fall back to the undo snapshot seeded above.
						}
					}
					ctx.ui.setEditorText(optimized);
				}

				ctx.ui.notify(
					optimized === draft
						? "优化结果与原文相同，已保留原文。"
						: addedToHistory
							? "已填入优化后的指令；原稿已加入输入历史，按上键可回看。"
							: "已填入优化后的指令；可用编辑器撤销恢复原文。",
					"info",
				);
			} catch (error) {
				if (activeRequest !== request) return;
				if (timedOut) {
					tryRestoreDraft(ctx, draft, sessionId);
					safeNotify(ctx, "优化超时，已恢复原文。", "error");
				} else if (!controller.signal.aborted) {
					tryRestoreDraft(ctx, draft, sessionId);
					const message = error instanceof Error ? error.message : String(error);
					safeNotify(ctx, `优化失败，已恢复原文：${message}`, "error");
				}
			} finally {
				clearTimeout(timeoutHandle);
				if (activeRequest === request) {
					activeRequest = undefined;
					safeSetStatus(ctx, undefined);
				}
			}
		},
	});

	pi.registerCommand("optimize-model", {
		description: "选择指令优化使用的模型",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("模型选择仅支持交互式 TUI 模式。", "error");
				return;
			}
			if (activeRequest) {
				ctx.ui.notify("已有优化请求进行中，请稍候。", "warning");
				return;
			}

			const followLabel = `跟随当前会话模型（推荐，命中缓存）${ctx.model ? ` — ${ctx.model.provider}/${ctx.model.id}` : ""}`;
			const models = [...ctx.modelRegistry.getAvailable()].sort((a, b) =>
				`${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`),
			);
			const byLabel = new Map<string, Model<any>>();
			const options = [followLabel];
			for (const model of models) {
				const label = `${model.provider}/${model.id}`;
				options.push(label);
				byLabel.set(label, model);
			}

			const choice = await ctx.ui.select("选择指令优化模型", options);
			if (!choice) return;

			if (choice === followLabel) {
				saveOptimizerConfig({ model: null });
				ctx.ui.notify("已切换为跟随当前会话模型（推荐，可命中缓存）。", "info");
				return;
			}

			const selected = byLabel.get(choice);
			if (!selected) return;

			if (ctx.model && isSameModel(selected, ctx.model)) {
				saveOptimizerConfig({ model: null });
				ctx.ui.notify("已切换为跟随当前会话模型（推荐，可命中缓存）。", "info");
				return;
			}

			const detail = ctx.model
				? `所选模型 ${selected.provider}/${selected.id} 不是当前会话模型（${ctx.model.provider}/${ctx.model.id}），无法复用当前会话缓存，延迟和费用可能增加。仍要切换吗？`
				: `当前会话没有活动模型，无法复用会话缓存，延迟和费用可能增加。仍要切换吗？`;
			const confirmed = await ctx.ui.confirm("优化模型提醒", detail);
			if (!confirmed) return;

			saveOptimizerConfig({ model: { provider: selected.provider, id: selected.id } });
			ctx.ui.notify(`已切换优化模型：${selected.provider}/${selected.id}`, "info");
		},
	});
}
