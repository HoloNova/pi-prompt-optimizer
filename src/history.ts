/**
 * Pi records every submitted editor text in prompt history before running a
 * slash command. For `/optimize <draft>`, keep only the draft in history so the
 * command wrapper itself never becomes a history entry.
 *
 * Returns `undefined` when the text is not an `/optimize` command.
 */
export function extractOptimizeHistoryText(text: string): string | undefined {
	const match = /^\/optimize(?:\s+([\s\S]*))?$/.exec(text);
	if (!match) return undefined;
	return (match[1] ?? "").trim();
}
