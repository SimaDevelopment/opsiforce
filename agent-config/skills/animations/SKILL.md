---
name: animations
description: Animations and motion design with motion/react. Load whenever animating any UI element — entrance/exit, hover/tap, drag, swipe-to-dismiss, scroll reveal, layout/shared transition (layoutId, LayoutGroup), page change, staggered list, tab indicator, parallax, scroll progress, imperative sequencing (useAnimate), motion values + transforms (rotate-on-drag, opacity-on-scroll), or prefers-reduced-motion.
---

# Animations (motion/react)

The project uses **motion** (formerly Framer Motion), preinstalled. Import everything from `motion/react`, never `framer-motion`; the runtime API is identical.

## Project rules

- **Animate `transform` and `opacity`, not `width`/`height`/`top`/`left`** — only those are GPU-accelerated. Animating layout properties causes jank; add the `layout` prop to let Motion move an element whose size or position changes.
- **Wrap conditional renders in `AnimatePresence`** — exit animations don't fire without it. Every direct child needs a unique, stable `key`, or React reuses the DOM node and the exit never runs.
- **Honor `prefers-reduced-motion`** with `useReducedMotion`: when it is true, keep opacity changes and drop transforms (parallax, slide-in, scale) to zero. Don't disable animation entirely.
- **Spring physics for UI feedback, tweens for content reveals** — springs feel natural for buttons and tabs; tweens are predictable for hero fades and stagger lists. Past about 30 animated items, switch springs to short tweens (`duration: 0.2, ease: "easeOut"`).
- **Keep one small set of transition presets** in one module and reuse them, so timings stay consistent across the App.

## Modals

A modal is the `ui` skill's `Dialog`, which brings the focus trap, ARIA and ESC-to-close. Add motion to its open/close only when you need a non-default entrance.

## Patterns

- **Lists**: stagger children through parent `variants` (`staggerChildren`) rather than animating items one by one. For add/remove, `AnimatePresence mode="popLayout"` with `layout` on each item.
- **Shared element** (tab indicator, expanding card): the same `layoutId` string on both renders, inside a `LayoutGroup` so ids don't collide with another group on the page.
- **Route transitions**: wrap the router outlet in `AnimatePresence mode="wait"` keyed by `location.pathname`, so the exit completes before the next page mounts.
- **Scroll reveal**: `useInView(ref, { once: true })`; without `once` it fires on every enter and exit.
- **Scroll- or drag-driven values**: bind `useScroll`/`useMotionValue` through `useTransform` into `style`; motion values update without React re-renders.
- **Event-triggered sequences**: `useAnimate`.
