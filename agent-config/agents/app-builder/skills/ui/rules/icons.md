# Icons

The icon library for this project is **lucide-react** (pre-installed, 1500+ icons). Browse all at https://lucide.dev/icons.

## Import

Named imports from `lucide-react`, e.g. `import { Plus, Trash2 } from "lucide-react"`.

## Don't guess icon names

Common wrong guesses:

| Guess     | Actual          |
| --------- | --------------- |
| `Memory`  | `MemoryStick`   |
| `Error`   | `AlertCircle`   |
| `Refresh` | `RefreshCw`     |
| `Close`   | `X`             |
| `Delete`  | `Trash2`        |
| `Add`     | `Plus`          |
| `Edit`    | `Pencil` (or `SquarePen`) |

## Catalog by use case

**Actions:** `Plus`, `Trash2`, `Pencil`, `Save`, `Send`, `Download`, `Upload`, `Copy`, `RefreshCw`, `MoreHorizontal`, `ExternalLink`

**Navigation:** `Home`, `ArrowLeft`, `ArrowRight`, `ChevronRight`, `ChevronDown`, `ChevronUp`, `ChevronsUpDown`, `Menu`, `X`, `LogOut`

**Status:** `Check`, `CheckCircle`, `XCircle`, `AlertCircle`, `Info`, `Loader2`, `Clock`, `Zap`

**Content:** `FileText`, `Image`, `Folder`, `Database`, `Layout`, `Tag`, `Globe`, `Lock`

**Communication:** `Mail`, `Phone`, `Bell`, `MessageSquare`

**User:** `User`, `Users`, `Settings`, `Star`, `Heart`, `Eye`, `EyeOff`

**Data:** `Search`, `Filter`, `SortAsc`, `SortDesc`, `Calendar`, `BarChart3`, `TrendingUp`

## Icons inside components: no sizing

`Button`, `DropdownMenuItem`, `Alert`, `CommandItem`, `SelectItem`, `Tabs`, etc. handle icon sizing via their own CSS rules (`[&_svg:not([class*='size-'])]:size-4`). Don't add `size-4`, `w-4 h-4`, or `mr-2` — they fight the component defaults.

Inside a `Button`, place the icon before or after the label and let the button's `gap` space it: `<Button><Search />Search</Button>`, never `<Search className="mr-2 size-4" />`.

## Standalone icons: use `size-*` and semantic colors

Outside of a styled component, size with `size-*` (not `w-N h-N`) and color with semantic tokens (not raw Tailwind colors), e.g. `<Loader2 className="size-4 animate-spin" />`, `<XCircle className="size-4 text-destructive" />`. An icon-only `Button` sizes its icon through `size="icon"`; the icon takes no class.

## Accessibility: `aria-label` and `aria-hidden`

Icon-only buttons need an `aria-label`; decorative icons beside text need `aria-hidden="true"`. Full rules and examples in `accessibility.md`.

## Pass icons as component values, not string keys

Don't build lookup maps from string keys to icon components — kills tree-shaking. Type the prop as `icon: React.ComponentType` and pass `icon={CheckIcon}`.
