import assert from "node:assert/strict";
import test from "node:test";

import { startSessionTitlePlugin } from "./runtime.js";

class EventQueue {
  values = [];
  waiters = [];
  closed = false;

  push(value) {
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.values.push(value);
  }

  close() {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ done: true });
  }

  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.values.length) return Promise.resolve({ value: this.values.shift(), done: false });
        if (this.closed) return Promise.resolve({ done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ done: true });
      },
    };
  }
}

function makeHarness(generateText = async () => ({ text: "Refactor session title logic" })) {
  const events = new EventQueue();
  const session = {
    id: "ses_test",
    title: "Initial generated title",
    model: { providerID: "test", id: "test-model" },
  };
  const updates = [];
  const generations = [];
  const ctx = {
    event: {
      subscribe: ({ signal }) => {
        signal.addEventListener("abort", () => events.close(), { once: true });
        return events;
      },
    },
    session: {
      get: async () => ({ ...session }),
      context: async () => Array.from({ length: 10 }, (_, index) => ({
        type: "user",
        text: `user turn ${index + 1}`,
      })),
      update: async ({ title }) => {
        session.title = title;
        updates.push(title);
        events.push({ type: "session.renamed", data: { sessionID: session.id, title } });
      },
    },
    experimental: {
      generate: {
        text: async (input) => {
          generations.push(input);
          return generateText(input);
        },
      },
    },
    model: { default: async () => ({ providerID: "test", id: "test-model" }) },
  };
  return { ctx, events, generations, updates };
}

function pushNewRootSession(events) {
  events.push({
    type: "session.created",
    data: { sessionID: "ses_test", title: "New session" },
  });
  events.push({
    type: "session.renamed",
    data: { sessionID: "ses_test", title: "Initial generated title" },
  });
}

function pushSuccessfulTurns(events, count) {
  for (let index = 0; index < count; index++) {
    events.push({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } });
  }
}

async function waitFor(predicate) {
  const deadline = Date.now() + 1500;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for plugin event processing");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("checks the theme every third turn and renames without adding chat messages", async () => {
  const { ctx, events, generations, updates } = makeHarness();
  const cleanup = startSessionTitlePlugin(ctx, { warn() {} });
  pushNewRootSession(events);
  pushSuccessfulTurns(events, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(generations.length, 0);
  assert.deepEqual(updates, []);

  pushSuccessfulTurns(events, 1);
  await waitFor(() => updates.length === 1);
  assert.deepEqual(updates, ["Refactor session title logic"]);
  assert.equal(generations.length, 1);
  assert.match(generations[0].prompt, /user turn 10/);
  cleanup();
});

test("respects a manual rename after the plugin's own title update", async () => {
  const { ctx, events, generations, updates } = makeHarness();
  const cleanup = startSessionTitlePlugin(ctx, { warn() {} });
  pushNewRootSession(events);
  pushSuccessfulTurns(events, 3);
  await waitFor(() => updates.length === 1);

  events.push({
    type: "session.renamed",
    data: { sessionID: "ses_test", title: "My hand-written title" },
  });
  // Keep the fake server's session record in sync with its rename event.
  ctx.session.get = async () => ({ id: "ses_test", title: "My hand-written title", model: { providerID: "test", id: "test-model" } });
  pushSuccessfulTurns(events, 3);
  await waitFor(() => events.values.length === 0);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(generations.length, 1);
  assert.deepEqual(updates, ["Refactor session title logic"]);
  cleanup();
});

test("keeps the existing title when background generation fails", async () => {
  const { ctx, events, generations, updates } = makeHarness(async () => {
    throw new Error("provider unavailable");
  });
  const cleanup = startSessionTitlePlugin(ctx, { warn() {} });
  pushNewRootSession(events);
  pushSuccessfulTurns(events, 3);
  await waitFor(() => generations.length === 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(updates, []);
  cleanup();
});

test("warns through console by default when background generation fails", async () => {
  const { ctx, events } = makeHarness(async () => {
    throw new Error("provider unavailable");
  });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(message);
  const cleanup = startSessionTitlePlugin(ctx);
  try {
    pushNewRootSession(events);
    pushSuccessfulTurns(events, 3);
    await waitFor(() => warnings.length === 1);
    assert.match(warnings[0], /Session theme title check failed/);
  } finally {
    cleanup();
    console.warn = originalWarn;
  }
});

test("times out a hung generation and allows later checks", async () => {
  let calls = 0;
  const { ctx, events, updates } = makeHarness(async () => {
    calls += 1;
    if (calls === 1) return new Promise(() => {});
    return { text: "Refactor session title logic" };
  });
  const warnings = [];
  const cleanup = startSessionTitlePlugin(ctx, {
    warn: (message) => warnings.push(message),
    generationTimeoutMs: 20,
  });
  pushNewRootSession(events);
  pushSuccessfulTurns(events, 3);
  await waitFor(() => warnings.length === 1 && calls === 1);
  assert.match(warnings[0], /Timed out after 20ms/);

  pushSuccessfulTurns(events, 3);
  await waitFor(() => updates.length === 1);
  assert.equal(calls, 2);
  assert.deepEqual(updates, ["Refactor session title logic"]);
  cleanup();
});

test("aborts an in-flight generation during cleanup without warning", async () => {
  let calls = 0;
  const { ctx, events } = makeHarness(async () => {
    calls += 1;
    return new Promise(() => {});
  });
  const warnings = [];
  const cleanup = startSessionTitlePlugin(ctx, {
    warn: (message) => warnings.push(message),
    generationTimeoutMs: 10_000,
  });
  pushNewRootSession(events);
  pushSuccessfulTurns(events, 3);
  await waitFor(() => calls === 1);
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(warnings, []);
});

test("warns when the event stream ends unexpectedly", async () => {
  const { ctx, events } = makeHarness();
  const warnings = [];
  const cleanup = startSessionTitlePlugin(ctx, { warn: (message) => warnings.push(message) });
  events.close();
  await waitFor(() => warnings.length === 1);
  assert.match(warnings[0], /stopped unexpectedly/);
  cleanup();
});
