import { parseTitleResponse, recentUserMessages, shouldCheckTitle } from "./logic.js";

const EVENT_TYPES = [
  "session.created",
  "session.deleted",
  "session.execution.succeeded",
  "session.renamed",
];

const DEFAULT_GENERATION_TIMEOUT_MS = 30_000;

function withTimeout(promise, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      callback();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`Timed out after ${timeoutMs}ms`)));
    }, timeoutMs);
    const onAbort = () => {
      finish(() => reject(new Error("Aborted")));
    };
    if (signal?.aborted) {
      finish(() => reject(new Error("Aborted")));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

const BUILTIN_TITLE_RENAME_WINDOW_MS = 5 * 60_000;

function valueOf(result) {
  return result?.data ?? result;
}

function modelRef(model) {
  if (typeof model?.providerID !== "string" || typeof model?.id !== "string") return undefined;
  return { providerID: model.providerID, id: model.id, ...(model.variant ? { variant: model.variant } : {}) };
}

function titlePrompt(title, messages) {
  return [
    "Update this OpenCode session title only if the conversation's main theme has materially changed.",
    "Ignore brief tangents. Return exactly KEEP, or one concise title of at most 64 characters. Do not explain.",
    `Current title: ${JSON.stringify(title ?? "")}`,
    "Recent user messages (oldest first):",
    JSON.stringify(messages),
  ].join("\n");
}

export async function startSessionTitlePlugin(ctx, options = {}) {
  const states = new Map();
  const controller = new AbortController();
  const warn = typeof options.warn === "function" ? options.warn : (message) => console.warn(message);
  const generationTimeoutMs =
    Number.isFinite(options.generationTimeoutMs) && options.generationTimeoutMs > 0
      ? options.generationTimeoutMs
      : DEFAULT_GENERATION_TIMEOUT_MS;

  const builtinTitlePending = new Map();

  function markBuiltinTitlePending(sessionID) {
    const now = Date.now();
    for (const [id, timestamp] of builtinTitlePending) {
      if (now - timestamp >= BUILTIN_TITLE_RENAME_WINDOW_MS) builtinTitlePending.delete(id);
    }
    builtinTitlePending.set(sessionID, now);
  }

  function builtinTitleIsPending(sessionID) {
    const timestamp = builtinTitlePending.get(sessionID);
    if (typeof timestamp !== "number") return false;
    if (Date.now() - timestamp >= BUILTIN_TITLE_RENAME_WINDOW_MS) {
      builtinTitlePending.delete(sessionID);
      return false;
    }
    return true;
  }

  let titleHook;
  try {
    titleHook = await ctx.session.hook("title", (event) => {
      markBuiltinTitlePending(event.sessionID);
    });
  } catch {
    warn("Session theme title could not observe OpenCode title generation.");
  }

  async function checkTheme(sessionID, state) {
    if (state.checking || state.manual || controller.signal.aborted) return;
    state.checking = true;
    try {
      const session = valueOf(await ctx.session.get({ sessionID }));
      if (!session || session.parentID || state.manual) return;

      if (state.initialTitleSeen && session.title !== state.title) {
        state.manual = true;
        return;
      }
      if (!state.initialTitleSeen) {
        if (typeof state.title === "string" && session.title !== state.title && !builtinTitleIsPending(sessionID)) {
          state.title = session.title;
          state.initialTitleSeen = true;
          state.manual = true;
          return;
        }
        state.title = session.title;
        state.initialTitleSeen = true;
      }

      const context = valueOf(await ctx.session.context({ sessionID }));
      const messages = recentUserMessages(context);
      if (messages.length === 0 || state.manual) return;

      const selectedModel = modelRef(session.model) ?? modelRef(valueOf(await ctx.model.default()));
      if (!selectedModel) return;

      const generated = valueOf(await withTimeout(
        ctx.experimental.generate.text({
          model: selectedModel,
          prompt: titlePrompt(state.title, messages),
        }),
        generationTimeoutMs,
        controller.signal,
      ));
      const title = parseTitleResponse(generated?.text, state.title);
      if (!title || state.manual || controller.signal.aborted) return;

      // Do not overwrite a title changed while the background request was running.
      const latest = valueOf(await ctx.session.get({ sessionID }));
      if (!latest || latest.title !== state.title || state.manual) {
        if (latest?.title !== state.title) state.manual = true;
        return;
      }

      state.pendingTitle = title;
      await ctx.session.update({ sessionID, title });
      state.title = title;
      state.pendingTitle = undefined;
    } catch (error) {
      state.pendingTitle = undefined;
      // A failed auxiliary title request must never affect the conversation.
      if (!controller.signal.aborted) {
        const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
        warn(`Session theme title check failed; keeping the current title.${detail}`);
      }
    } finally {
      state.checking = false;
    }
  }

  const subscription = ctx.event.subscribe({ types: EVENT_TYPES, signal: controller.signal });
  void (async () => {
    try {
      for await (const event of subscription) {
        const data = event?.data;
        const sessionID = data?.sessionID;
        if (typeof sessionID !== "string") continue;

        if (event.type === "session.created") {
          // Deliberately limit this feature to sessions created while enabled;
          // titles of sessions that predate the plugin may already be manual.
          if (!data.parentID) {
            states.set(sessionID, {
              turns: 0,
              title: data.title,
              initialTitleSeen: false,
              pendingTitle: undefined,
              manual: false,
              checking: false,
            });
          }
          continue;
        }

        if (event.type === "session.deleted") {
          states.delete(sessionID);
          builtinTitlePending.delete(sessionID);
          continue;
        }

        const state = states.get(sessionID);
        if (!state) continue;

        if (event.type === "session.renamed") {
          if (state.pendingTitle === data.title) {
            state.title = data.title;
            state.pendingTitle = undefined;
          } else if (builtinTitleIsPending(sessionID)) {
            // OpenCode's own title generation is not a manual rename.
            state.title = data.title;
            state.initialTitleSeen = true;
            builtinTitlePending.delete(sessionID);
          } else if (data.title !== state.title) {
            state.title = data.title;
            state.initialTitleSeen = true;
            state.manual = true;
          }
          continue;
        }

        if (event.type === "session.execution.succeeded") {
          state.turns += 1;
          if (shouldCheckTitle(state.turns)) void checkTheme(sessionID, state);
        }
      }
      if (!controller.signal.aborted) warn("Session theme title event listener stopped unexpectedly.");
    } catch {
      if (!controller.signal.aborted) warn("Session theme title event listener stopped unexpectedly.");
    }
  })();

  return () => {
    controller.abort();
    if (typeof titleHook?.dispose === "function") void titleHook.dispose();
  };
}
