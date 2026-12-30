# Agent Plugins

Personal plugins for AI coding agents. OpenCode plugins live under `opencode/`; Pi extensions live under `pi/`.

## OpenCode: Dynamic session titles

`opencode/session-theme-title` updates a session's saved title when its main conversation theme changes. It checks every
three completed turns, observes OpenCode's built-in title generation so manually renamed sessions stay as-is, and uses
a transient model request that does not add a message to the chat. The check uses the session's selected model and
recent user messages, so it may incur provider usage.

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

## Pi extensions

`pi/` contains personal Pi extensions. Copy or symlink the desired files into `~/.pi/agent/extensions/` (Pi auto-discovers
`*.ts` and `*.js` there).

The session title extensions update a Pi session's display name (and the tmux window name, when running under tmux) when
the conversation theme changes:

- `pi/session-theme-title.ts` — checks every 3 completed turns, title up to 64 characters.
- `pi/session-theme-title-short.ts` — experimental variant limiting titles to 3 words.

Only one of the two session title extensions should be active at a time.
