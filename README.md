# Agent Plugins

Personal plugins for AI coding agents. OpenCode plugins live under `opencode/`.

## OpenCode: Dynamic session titles

`opencode/session-theme-title` updates a session's saved title when its main conversation theme changes. It checks every
three completed turns, keeps manually renamed sessions as-is after the initial OpenCode title is observed, and uses a
transient model request that does not add a message to the chat. The check uses the session's selected model and recent
user messages, so it may incur provider usage.

Run the plugin tests from its directory:

```sh
cd opencode/session-theme-title
npm test
```

To enable it globally, link its entrypoint into OpenCode's global plugin directory from the repository root:

```sh
ln -sfn "$(pwd)/opencode/session-theme-title/index.js" \
  "$HOME/.config/opencode/plugins/session-theme-title.js"
```

The OpenCode global config discovers direct plugin files in that directory. The symlink keeps the repository copy as
the live source.
