---
name: dnd-kit
description: Add drag-and-drop functionality with @dnd-kit. Use whenever the user wants to reorder items, sort a list, build a kanban board, or any drag-to-rearrange interaction. For reordering/sorting use dnd-kit; for free-drag/swipe gestures (drag a card around, swipe-to-dismiss) use the animations skill.
---

# dnd-kit — Drag and Drop

`@dnd-kit/core`, `@dnd-kit/sortable` and `@dnd-kit/utilities` are preinstalled.

## Key rules

- Every draggable item needs a unique string `id`.
- A sortable list is a `DndContext` (with `closestCenter`) around a `SortableContext`; each item calls `useSortable` and spreads `attributes` and `listeners` on its drag handle.
- Apply `CSS.Transform.toString(transform)` and `transition` as the item's inline style.
- Reorder in `onDragEnd` with `arrayMove` from `@dnd-kit/sortable`, and only when `over` is set and differs from `active`.
- Use `DragOverlay` for a floating preview during drag.

## Kanban board (multiple columns)

Each column is a droppable zone (`useDroppable`) holding its own `SortableContext`. On drop, `over.id` is either a column id (dropped on empty space) or a card id (dropped on another card): resolve both to a column, then move the card. When source and target column are the same, reorder with `arrayMove` instead.
