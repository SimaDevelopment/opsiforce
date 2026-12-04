#!/bin/bash
real=/usr/local/lib/node_modules/agent-browser/bin/agent-browser.js

session="${AGENT_BROWSER_SESSION:-default}"
previous=""
for arg in "$@"; do
  [ "$previous" = --session ] && session="$arg"
  [ "$arg" = --state ] && exec "$real" "$@"
  previous="$arg"
done

export AGENT_BROWSER_PROFILE="${AGENT_BROWSER_PROFILE:-${XDG_DATA_HOME:-$HOME/.local/share}/agent-browser/profiles/${session//[^A-Za-z0-9_-]/_}}"
exec "$real" "$@"
