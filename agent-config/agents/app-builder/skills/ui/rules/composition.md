# Composition

## Items always live inside their Group

Never render items directly inside the content container: `SelectContent` > `SelectGroup` > `SelectItem`, never `SelectContent` > `SelectItem`.

| Item                                          | Group                  |
| --------------------------------------------- | ---------------------- |
| `SelectItem`, `SelectLabel`                   | `SelectGroup`          |
| `DropdownMenuItem`, `DropdownMenuLabel`, sub  | `DropdownMenuGroup`    |
| `CommandItem`                                 | `CommandGroup`         |

## Dialog / Sheet / AlertDialog need a Title

Required by Radix for screen readers. Use `className="sr-only"` if the design hides the title visually. Same applies to `*Description` — omit by wrapping it in `sr-only` if not visible. Read `frontend/src/components/ui/dialog.tsx` (and `sheet.tsx`, `alert-dialog.tsx`, `drawer.tsx`) for the header parts.

## Card uses full composition

Don't dump everything into `CardContent`: title and description go in `CardHeader`, actions in `CardFooter`. Read `frontend/src/components/ui/card.tsx` for its parts.

## `Button` has no `isPending` / `isLoading` prop

Compose with `disabled` + a spinner icon.

```tsx
<Button disabled={mutation.isPending}>
  {mutation.isPending && <Loader2 className="animate-spin" />}
  {mutation.isPending ? "Saving…" : "Save"}
</Button>
```

## `TabsTrigger` must be inside `TabsList`

Never render `TabsTrigger` directly under `Tabs`. Read `frontend/src/components/ui/tabs.tsx` for its parts.

## `Avatar` always needs `AvatarFallback`

Image loads can fail. Always provide initials or a fallback icon inside `AvatarFallback`.

## Use existing components, not custom markup

| Instead of                                              | Use                                          |
| ------------------------------------------------------- | -------------------------------------------- |
| `<hr>` or `<div className="border-t">`                  | `<Separator />`                              |
| `<div className="animate-pulse bg-...">`                | `<Skeleton className="h-4 w-3/4" />`         |
| `<span className="rounded-full bg-green-100 ...">`      | `<Badge>` (status hues: the `frontend-design` skill's §Colored status badges) |
| Custom toast / notification component                   | `<Toaster />` from `@/components/ui/sonner` (mount once); call `toast()` from sonner anywhere |

## Choosing overlay components

| Use case                                    | Component       |
| ------------------------------------------- | --------------- |
| Focused task that requires input            | `Dialog`        |
| Destructive-action confirmation             | `AlertDialog`   |
| Side panel with details / filters (desktop) | `Sheet`         |
| Mobile-first bottom sheet (swipeable)       | `Drawer`        |
| Quick info on hover                         | `HoverCard`*    |
| Small contextual content on click           | `Popover`       |
| Cmd+K search palette                        | `CommandDialog` |
| Toast notification                          | `Toaster` + `toast()` from sonner |

\* `HoverCard` Radix primitive is installed — wrap it yourself in `components/ui/` using the same pattern as `popover.tsx`.

**Sheet vs Drawer**: both are "panel that slides in." Pick `Sheet` when the design is desktop-first (filters, settings, secondary nav). Pick `Drawer` when it's mobile-first or needs swipe-to-dismiss (mobile checkout step, bottom action sheet). For a single component that's both, see [patterns.md](patterns.md) §Responsive: Dialog on desktop, Drawer on mobile.

## Choosing form controls

Full "Choosing a control" table (Input / Textarea / Select / combobox / Switch / Checkbox / RadioGroup / ToggleGroup / OTP / date) is in `forms.md`.

## URL reflects significant state

Filters, tabs, pagination, expanded panels, sort order — anything a user might want to share, refresh, or back-button-out-of — belongs in the URL, not just `useState`. Default the rule: **if it changes the screen meaningfully, sync it to query params.** How: [navigation.md](navigation.md) §URL-synced search, filter, sort, pagination.

## Destructive actions: confirm or undo, never immediate

Two acceptable patterns — pick one based on undo cost:

- **Confirm before**: show an `AlertDialog` for actions that are expensive to undo (delete account, drop table).
- **Undo after**: perform optimistically, show a toast with an "Undo" action — best for low-stakes deletes (delete row, archive item) where the friction of a confirmation dialog is worse than the rare undo.

Never silently delete with no recovery path.

## `asChild` rule (radix triggers)

Triggers and close buttons accept `asChild` to *replace* the rendered element with their child. Use it to keep DOM flat — never wrap in extra divs. `<DialogTrigger asChild><Button>Open</Button></DialogTrigger>` is right; a `<div>` between trigger and `Button` breaks Radix's keyboard and focus wiring.

`asChild` requires *exactly one* React element child. Multiple children → React error.

Components that take `asChild`: `DialogTrigger`, `SheetTrigger`, `AlertDialogTrigger`, `DropdownMenuTrigger`, `PopoverTrigger`, `TooltipTrigger`, `DialogClose`, `SheetClose`, `Button` (when wrapping `<a>`).
