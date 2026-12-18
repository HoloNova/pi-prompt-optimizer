import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface PinnedModel {
	provider: string;
	id: string;
}

export interface OptimizerConfig {
	model: PinnedModel | null;
}

export function getConfigPath(): string {
	return join(getAgentDir(), "prompt-optimizer.json");
}

export function loadOptimizerConfig(): OptimizerConfig {
	const path = getConfigPath();
	if (!existsSync(path)) return { model: null };

	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		if (parsed && typeof parsed === "object" && "model" in parsed) {
			const model = (parsed as { model?: unknown }).model;
			if (model && typeof model === "object") {
				const provider = (model as { provider?: unknown }).provider;
				const id = (model as { id?: unknown }).id;
				if (typeof provider === "string" && provider && typeof id === "string" && id) {
					return { model: { provider, id } };
				}
			}
		}
	} catch {
		// An unreadable config falls back to the current session model.
	}

	return { model: null };
}

export function saveOptimizerConfig(config: OptimizerConfig): void {
	const path = getConfigPath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf-8");
}
