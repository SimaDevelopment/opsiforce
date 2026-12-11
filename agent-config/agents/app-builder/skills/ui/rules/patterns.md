# Composition Patterns (Recipes)

Recipes for the most common UI patterns. Each shipped component's parts and props are in its file under `frontend/src/components/ui/`. Pair with `composition.md` (the rules) and `forms.md` (form-specific recipes).

## Dialog with a form

Read `frontend/src/components/ui/dialog.tsx` for its parts. Put the `<form>` inside `DialogContent` after the header, with `DialogFooter` and its submit button inside the form so Enter and the button both submit.

## AlertDialog for destructive confirmations

Read `frontend/src/components/ui/alert-dialog.tsx` for its parts: the title asks the question, the description says what is lost, `AlertDialogCancel` and `AlertDialogAction` close it.

## Select with grouped options

Read `frontend/src/components/ui/select.tsx` for its parts; items sit in a `SelectGroup` (`composition.md`). For `react-hook-form`, wrap with `<Controller>` since `<Select>` is uncontrolled-via-callback (no `register()`).

## DropdownMenu (row actions)

Read `frontend/src/components/ui/dropdown-menu.tsx` for its parts. Row actions are a ghost icon `Button` (`MoreHorizontal`, with an `aria-label`) as the trigger, `align="end"` on the content, `onSelect` on items, and `variant="destructive"` on the delete item.

## Sheet (side panel — desktop)

Read `frontend/src/components/ui/sheet.tsx` for its parts; pick the edge with `side` on `SheetContent`.

## Drawer (bottom sheet — mobile, swipeable)

Read `frontend/src/components/ui/drawer.tsx` for its parts. The drag handle (rounded pill) auto-renders for `direction="bottom"` (default). For side drawers, pass `direction="right"` (or left/top); the handle is hidden.

## Responsive: Dialog on desktop, Drawer on mobile

One `ResponsiveModal` component with the same `open` / `onOpenChange` / title / children props that renders a `Dialog` at `(min-width: 768px)` and a `Drawer` below it. The template has no media-query hook: write a small `useMediaQuery` over `window.matchMedia` that subscribes to its `change` event.

## Responsive App Shell (sidebar + mobile drawer)

The layout for any app with two or more pages. **One component, one nav list** — rendered in both the desktop sidebar and the mobile drawer, so they can never diverge and the mobile menu can't be omitted. This is the fix for the most common mobile bug: a sidebar that's hidden on mobile with nothing to replace it.

```tsx
import { useState } from "react"
import { NavLink, Outlet } from "react-router-dom"
import { Menu, LayoutDashboard, FileText, Settings } from "lucide-react"
import { Drawer, DrawerContent, DrawerTrigger, DrawerTitle } from "@/components/ui/drawer"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/documents", label: "Documents", icon: FileText },
  { to: "/settings", label: "Settings", icon: Settings },
]

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col gap-1">
      {NAV.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
              isActive
                ? "bg-secondary text-secondary-foreground"
                : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground",
            )
          }
        >
          <Icon className="size-4 shrink-0" />
          {label}
        </NavLink>
      ))}
    </nav>
  )
}

export default function AppShell() {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <aside className="hidden w-64 shrink-0 border-r p-4 md:block">
        <div className="mb-6 px-3 text-lg font-semibold">App Name</div>
        <NavLinks />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-3 border-b px-4">
          <Drawer open={open} onOpenChange={setOpen} direction="left">
            <DrawerTrigger asChild>
              <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation">
                <Menu />
              </Button>
            </DrawerTrigger>
            <DrawerContent className="p-4">
              <DrawerTitle className="mb-6 px-3 text-lg">App Name</DrawerTitle>
              <NavLinks onNavigate={() => setOpen(false)} />
            </DrawerContent>
          </Drawer>
          <span className="font-medium">Dashboard</span>
        </header>

        <main className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
```

Use it as the `element` of the layout route in `frontend/src/App.tsx`, in place of the template's top-nav `Layout`. That `Layout` is where the template mounts `<Toaster />`, so move the `Toaster` into the shell.

**Why it can't break on mobile:**
- The sidebar is `hidden md:block`; the hamburger is `md:hidden`. Exactly one is visible at every width — never both, never neither.
- Both the `<aside>` and the `<DrawerContent>` render the same `<NavLinks>` from the same `NAV` array, so the menus can't drift.
- `onNavigate={() => setOpen(false)}` closes the drawer after a tap — without it the menu stays open over the freshly-navigated page.
- `min-w-0` on the content column stops long content from pushing the layout wider than the viewport.
- `DrawerContent` reads `direction="left"` and anchors itself full-height on the left automatically — no positioning classes needed.

**Before reporting a multi-page app done, verify at 375px** with `agent-browser`: the hamburger appears, opens the drawer, and every destination is reachable; at ≥768px the sidebar is visible and the hamburger is gone.

## Tabs

Read `frontend/src/components/ui/tabs.tsx` for its parts; triggers sit in `TabsList` (`composition.md`).

## Toasts (Sonner)

The template mounts `<Toaster />` once, in the `Layout` of `frontend/src/App.tsx`; call `toast.success` / `toast.error` / `toast.promise` from `sonner` anywhere — no Context needed. An undo toast passes `action: { label: "Undo", onClick }`. `richColors` on the `Toaster` adds semantic-colored backgrounds for success/error/warning.

## Tooltip

Read `frontend/src/components/ui/tooltip.tsx`: each `Tooltip` already wraps itself in a `TooltipProvider`, so a root provider is only needed to share one delay across tooltips. The trigger takes `asChild` around a `Button`.

## Command palette (Cmd+K)

The `command` component covers two uses: **searchable list** inside any container, and **app-wide palette** via `CommandDialog`.

### App-wide Cmd+K palette

A `CommandDialog` whose `open` state toggles on a `keydown` listener for `k` with `metaKey || ctrlKey` (call `preventDefault()`, remove the listener on unmount). Each `CommandItem` closes the dialog and then runs its action; items sit in `CommandGroup`s (`composition.md`). Mount `<CommandPalette />` once near the root of `App.tsx` (outside `<Routes>`) so the shortcut works on every page.

### Searchable combobox (Command inside Popover)

A `Popover` whose trigger is an outline `Button` with `role="combobox"` showing the selected label and a `ChevronsUpDown` icon; its content (`p-0`) holds a `Command` with `CommandInput`, `CommandEmpty` and a `CommandGroup` of items. Set each `CommandItem`'s `value` to its label so search matches what the user sees, and close the popover in `onSelect`.

## Adding components that aren't pre-built

These Radix primitives are installed but not wrapped: `accordion`, `aspect-ratio`, `collapsible`, `context-menu`, `hover-card`, `menubar`, `navigation-menu`, `progress`, `radio-group`, `scroll-area`, `slider`, `slot`, `toggle`, `toggle-group`. Wrap them yourself in `components/ui/`.

### Simple wrap

Copy the shape of `frontend/src/components/ui/separator.tsx`: a function component over the primitive's `Root` that takes `React.ComponentProps<typeof Primitive.Root>`, sets `data-slot`, merges `className` through `cn()`, and spreads the rest.

### Wrap with `cva` variants

Copy the shape of `frontend/src/components/ui/button.tsx` (or `badge.tsx`): a `cva` with `variants` and `defaultVariants`, props typed with `VariantProps<typeof variants>`.
