# OpenCode's Tailwind stylesheet is attached only while a Project surface is mounted

The vendored OpenCode app ships its own Tailwind build in `app/src/index.css`. It declares the same cascade layers as the shell's stylesheet (`theme, base, components, utilities`) and many of the same utility class names, compiled against OpenCode's theme. Layers with the same name merge across stylesheets, so once OpenCode's sheet joins the page, its plain utilities sit after the shell's responsive ones in one `utilities` layer. OpenCode's `.flex-col` then beats the shell's `sm:flex-row` on the same element, and every page visited after a chat loses its responsive layout until a reload. Its theme variables (`--text-sm`, `--radius-md`, `--font-weight-medium` and others) replace the shell's on `:root` too.

**The platform imports OpenCode's `index.css` as text and puts it in the document only while a `ProjectView` is mounted, which covers a Project page and a Builder chat. The last one to unmount removes it.** OpenCode's own `import "@/index.css"` resolves to that same text and adds nothing. Inside a Project surface the cascade is the one OpenCode's chat has always rendered with. Every other page holds only the shell's stylesheet.

## Considered options

- **Wrap OpenCode's sheet in a named cascade layer below the shell's utilities** — rejected because any single layer order breaks one side. With the shell's utilities on top, OpenCode-only variants such as `md:pb-10` and `hover:bg-v2-*` lose to the shell's copies of the shared base classes inside the chat. That is the same bug turned around. With the whole sheet between `base` and `components`, OpenCode's preflight also beats the shell's `html *` border colour on every page.
- **Scope OpenCode's utilities to the embed with `@scope`** — rejected because OpenCode's dialogs, menus and tooltips portal to `document.body`, outside any root the platform could scope to.
- **Give the shell's Tailwind a class prefix** — rejected for the size of the change: every class in the platform's source.

## Consequences

- A production build no longer merges OpenCode's Tailwind output into the shell's CSS file. It ships as a string in the JavaScript and is parsed when a Project surface first mounts.
- The shell around a mounted chat (sidebar, header) still resolves OpenCode's colliding theme variables, as it always has.
- Anything outside a Project surface that renders an OpenCode component which needs OpenCode's utilities or tokens must hold the stylesheet the same way.
