import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MARKER = "session-theme-title";
const CHECK_EVERY = 3;

type SessionEntryLike = {
	type?: string;
	customType?: string;
	name?: string;
	data?: { title?: string };
	message?: { role?: string; content?: unknown };
};

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((part): part is { type: string; text: string } =>
			!!part && typeof part === "object" && (part as any).type === "text" && typeof (part as any).text === "string",
		)
		.map((part) => part.text)
		.join("\n");
}

function recentUserMessages(entries: SessionEntryLike[], limit = 8, maxLength = 1200): string[] {
	if (!Array.isArray(entries)) return [];
	return entries
		.filter((entry) => entry?.type === "message" && entry.message?.role === "user")
		.map((entry) => extractText(entry.message?.content).trim())
		.filter(Boolean)
		.slice(-limit)
		.map((text) => (text.length > maxLength ? `${text.slice(0, maxLength)}…` : text));
}

function parseTitleResponse(response: string | undefined, currentTitle: string | undefined): string | null {
	if (typeof response !== "string" || /[\r\n]/.test(response)) return null;

	let title = response.trim();
	if (/^(?:KEEP|UNCHANGED|NO CHANGE)$/i.test(title)) return null;
	if (
		(title.startsWith('"') && title.endsWith('"')) ||
		(title.startsWith("'") && title.endsWith("'")) ||
		(title.startsWith("`") && title.endsWith("`"))
	) {
		title = title.slice(1, -1).trim();
	}
	title = title.replace(/\s+/g, " ");
	if (!title || title.toLowerCase() === String(currentTitle ?? "").trim().toLowerCase()) return null;
	return title.slice(0, 64).trim();
}

function titlePrompt(title: string | undefined, messages: string[]): string {
	return [
		"Update this Pi session title only if the conversation's main theme has materially changed.",
		"Ignore brief tangents. Return exactly KEEP, or one concise title of at most 64 characters. Do not explain.",
		`Current title: ${JSON.stringify(title ?? "")}`,
		"Recent user messages (oldest first):",
		JSON.stringify(messages),
	].join("\n");
}

function renameTmuxTab(title: string | undefined): void {
	if (!process.env.TMUX || !process.env.TMUX_PANE) return;
	const name = title?.trim() || "pi";
	execFile("tmux", ["display-message", "-p", "-t", process.env.TMUX_PANE, "#{window_id}"], (err, stdout) => {
		if (err) return;
		const windowId = stdout.trim();
		if (!windowId) return;
		execFile("tmux", ["rename-window", "-t", windowId, name], () => {});
	});
}

/** True when the current session name was last set automatically by this extension. */
function isAutoName(entries: SessionEntryLike[], currentName: string | undefined): boolean {
	if (!currentName) return true;
	let lastInfoIndex = -1;
	let markerIndex = -1;
	let markerTitle: string | undefined;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		if (entry?.type === "session_info") {
			lastInfoIndex = i;
		} else if (entry?.type === "custom" && entry.customType === MARKER) {
			markerIndex = i;
			markerTitle = entry.data?.title;
		}
	}
	return markerIndex > lastInfoIndex && markerTitle === currentName;
}

export default function (pi: ExtensionAPI) {
	let state = {
		title: undefined as string | undefined,
		manual: false,
		turns: 0,
		checking: false,
		pendingTitle: undefined as string | undefined,
	};
	let controller = new AbortController();

	pi.on("session_start", async (_event, ctx) => {
		controller.abort();
		controller = new AbortController();
		const entries = ctx.sessionManager.getEntries() as SessionEntryLike[];
		const name = ctx.sessionManager.getSessionName();
		state = {
			title: name,
			manual: !!name && !isAutoName(entries, name),
			turns: 0,
			checking: false,
			pendingTitle: undefined,
		};
		if (name) renameTmuxTab(name);
	});

	pi.on("session_shutdown", async () => {
		controller.abort();
	});

	pi.on("session_info_changed", async (event) => {
		const name = event.name;
		renameTmuxTab(name);
		if (state.pendingTitle && name === state.pendingTitle) {
			state.title = name;
			state.pendingTitle = undefined;
			return;
		}
		if (name !== state.title) {
			state.title = name;
			state.pendingTitle = undefined;
			state.manual = true;
		}
	});

	pi.on("agent_settled", async (event, ctx) => {
		if (event.aborted) return;
		state.turns += 1;
		if (state.turns % CHECK_EVERY === 0) void checkTheme(ctx);
	});

	async function checkTheme(ctx: any): Promise<void> {
		if (state.checking || state.manual || controller.signal.aborted) return;
		const ownState = state;
		const ownController = controller;
		state.checking = true;
		try {
			const latestName = ctx.sessionManager.getSessionName();
			if (latestName !== ownState.title) {
				ownState.title = latestName;
				ownState.pendingTitle = undefined;
				ownState.manual = true;
				return;
			}

			const messages = recentUserMessages(ctx.sessionManager.getBranch());
			if (messages.length === 0) return;

			const model = ctx.model;
			if (!model || !ctx.modelRegistry.hasConfiguredAuth(model)) return;

			const response = await ctx.modelRegistry.complete(
				model,
				{
					messages: [
						{
							role: "user" as const,
							content: [{ type: "text" as const, text: titlePrompt(ownState.title, messages) }],
							timestamp: Date.now(),
						},
					],
				},
				{
					signal: ownController.signal,
					cacheRetention: "none",
					sessionId: randomUUID(),
				},
			);
			if (ownState.manual || ownController.signal.aborted) return;
			if (response.stopReason === "error") return;

			const text = response.content
				.filter((c): c is { type: "text"; text: string } => c.type === "text")
				.map((c) => c.text)
				.join("\n");
			const title = parseTitleResponse(text, ownState.title);
			if (!title) return;

			// Do not overwrite a title changed while the background request was running.
			const latest = ctx.sessionManager.getSessionName();
			if (latest !== ownState.title || ownState.manual) {
				if (latest !== ownState.title) {
					ownState.title = latest;
					ownState.manual = true;
				}
				return;
			}

			ownState.pendingTitle = title;
			pi.setSessionName(title);
			ownState.title = title;
			ownState.pendingTitle = undefined;
			pi.appendEntry(MARKER, { title });
		} catch {
			// A failed auxiliary title request must never affect the conversation.
		} finally {
			ownState.checking = false;
		}
	}
}
