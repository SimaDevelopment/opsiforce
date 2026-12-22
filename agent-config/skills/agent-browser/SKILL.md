---
name: agent-browser
description: Browser automation for testing and debugging — open pages, take snapshots, click/fill elements, inspect network requests, verify UI. Use when you need to visually test the app, verify a feature works, debug UI issues, or investigate what the user sees.
---

# agent-browser

Run `agent-browser skills get core` before your first interaction in a session: the CLI serves the guide for its own version, and the guide ends with a table of what else to load. For a command or flag it leaves out, run `agent-browser skills get core --ref commands` or `agent-browser <command> --help`.

The rest of this skill is what that guide cannot know about this environment.

## A session keeps its sign-in

Each `--session <name>` has its own browser profile on the workspace volume: cookies and site storage survive `agent-browser close` and a restart of the Project; open tabs do not. Reuse a session name to stay signed in, as after the user signed in on the screen; take a new name when a page must load as a first visit. The profile is what keeps a sign-in here: `--restore` and `auth save` store under the home directory, which a restart clears.

## Debugging the App

Verify the App booted before opening the browser (`platform` §Verify the App booted). Then open it at `http://localhost:$APP_PORT`, snapshot it, and read the failed requests and process errors behind what you see (`platform` §Investigate failed requests and crashes).

## Showing the browser to the user

The browser is headless unless you pass `--headed`. A headed window opens on the screen beside the user's chat (`DISPLAY=:99`), which every GUI app in the Project shares, those of child agents included.

```bash
agent-browser --session <name> --headed open <url>
desktop list
desktop show
desktop show <window-id>
```

`desktop list` prints window IDs and titles; `desktop show` brings the whole screen up beside the chat, and `desktop show <window-id>` one window.

Show the whole screen when the flow has popups, several windows or native dialogs: the one-window view shows only that window. Close a headed session when you are done with it.

Handing the screen to the user for a sign-in, an approval or a verification check, and what to call the screen when you write to them: `platform` §When the user has to see or do something themselves.
