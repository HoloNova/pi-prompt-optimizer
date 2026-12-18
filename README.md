# Pi Prompt Optimizer

A Pi coding-agent extension that rewrites your next instruction using the current session context, then puts the result back into the editor.

## Install

Install from npm:

```bash
pi install npm:pi-prompt-optimizer
```

Or install from GitHub:

```bash
pi install git:github.com/HoloNova/pi-prompt-optimizer
```

Try it for one run without installing:

```bash
pi -e npm:pi-prompt-optimizer
```

For local development, load this checkout directly:

```bash
pi -e .
```

or install it from the local directory:

```bash
pi install ./
```

## Usage

### Optimize a draft

```text
/optimize <your draft instruction>
```

The command sends the current conversation context and the draft to an optimizer model, then fills the rewritten instruction into the editor. The `/optimize` wrapper itself is stripped from prompt history; the original draft is stored as the most recent editor history entry. Press Up to view the original draft, and Down to return to the optimized result, using Pi's normal history behavior. The editor's undo stack is also seeded with the original draft as a fallback.

Because Pi clears the editor before running a slash command, the draft must be passed as the command argument.

### Choose the optimizer model

```text
/optimize-model
```

The default and recommended option is **follow the current session model**. It keeps the main request's prefix intact so the optimizer call has the best chance of reusing the provider's prompt cache. Switching to another model shows a warning: it cannot reuse the current session cache and may increase latency and cost.

The selection is stored in `prompt-optimizer.json` inside the Pi agent directory (`~/.pi/agent` by default).

## Request behavior

- Uses the active branch context with compaction already applied.
- Keeps the session's system prompt, active tool declarations, and message prefix unchanged.
- Appends the optimizer system instructions and draft after the current context.
- Reuses the session ID, keeps normal cache retention, disables server-side continuation for the side request, and disables tool calls.
- Does not add the optimizer exchange to the main conversation. Usage is recorded in Pi session statistics.
- Wraps the active editor component to access its normal history API while preserving the previous editor implementation. If another extension also replaces the editor, the wrapper composes with it when the editor exposes history support.
- Runs only in interactive TUI mode, when the agent is idle.
- If the editor is no longer empty when the result arrives, the result is discarded rather than overwriting new input.
- On failure, timeout (60 seconds), or empty result, the original draft is restored.

## Development

```bash
npm install
npm run typecheck
npm test
```
