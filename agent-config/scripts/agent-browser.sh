#!/bin/bash
real=/usr/local/lib/node_modules/agent-browser/bin/agent-browser.js

session="${AGENT_BROWSER_SESSION:-default}"
previous=""
for arg in "$@"; do
  [ "$previous" = --session ] && session="$arg"
  [ "$arg" = --state ] && exec "$real" "$@"
  previous="$arg"
done
case "$session" in "" | */* | *.*) exec "$real" "$@" ;; esac

sockets="${AGENT_BROWSER_SOCKET_DIR:-${XDG_RUNTIME_DIR:+$XDG_RUNTIME_DIR/agent-browser}}"
pid="${sockets:-$HOME/.agent-browser}/$session.pid"
[ -f "$pid" ] && kill -0 "$(cat "$pid")" 2>/dev/null && exec "$real" "$@"

export AGENT_BROWSER_PROFILE="${AGENT_BROWSER_PROFILE:-${XDG_DATA_HOME:-$HOME/.local/share}/agent-browser/profiles/$session}"
exec "$real" "$@"
