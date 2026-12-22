# Forms & Inputs

Covers form structure, validation, control choice, and the `react-hook-form` + `zod` patterns used in this project. `react-hook-form`, `@hookform/resolvers`, and `zod` are pre-installed.

## Field structure: `Label` + control + optional description

Every input needs a `<Label htmlFor>` paired with the control's `id`. Stack with `flex flex-col gap-2`. Stack the form itself with `flex flex-col gap-4` (or larger for sectioned forms). An optional description goes under the control as `text-muted-foreground text-xs`.

Never use `space-y-*` to stack fields — `gap-*` is the rule (see `styling.md`).

## Validation states: `aria-invalid` + matching error text

Shipped components (`Input`, `Textarea`, `Select`, `Checkbox`, `Switch`) honor `aria-invalid` — they switch to destructive ring/border when set. Pair with a `text-destructive text-sm` error message below the control.

For `react-hook-form`, derive `aria-invalid` from `formState.errors` — don't manage a separate state.

## Disabled state

Set `disabled` on the control. The shipped `Label` already handles `peer-disabled` styling.

## Choosing a control

| Need                              | Use                                              |
| --------------------------------- | ------------------------------------------------ |
| Single-line free text             | `Input`                                          |
| Multi-line text                   | `Textarea`                                       |
| Predefined options dropdown       | `Select`                                         |
| Searchable dropdown / many opts   | `Command` inside `Popover` (combobox pattern)    |
| Boolean toggle (settings)         | `Switch`                                         |
| Boolean toggle (form field)       | `Checkbox`                                       |
| Single choice from few options    | Build wrapper over Radix `RadioGroup`            |
| Toggle 2–5 options                | Build wrapper over Radix `ToggleGroup`           |
| OTP / verification code           | Numeric `<Input>` — no `InputOTP` wrapper shipped |
| Date / date range                 | `react-day-picker` in a `Popover` — the `dates` skill's references/picker.md |

Don't use a native `<select>` — use the `Select` component for styling consistency.

## HTML semantics on inputs

These attributes change keyboard, autofill, and validation behavior — set them deliberately, not by accident.

- **Always set `type`** — `email`, `tel`, `url`, `number`, `search`, `password`, `date`. Triggers correct mobile keyboards and browser validation.
- **Set `inputmode`** when `type` doesn't fully describe the keyboard you want. E.g. `type="text" inputmode="numeric"` for an OTP field, `inputmode="decimal"` for a price input.
- **Set `autocomplete`** to a meaningful value (`email`, `current-password`, `new-password`, `name`, `tel`, `street-address`, `cc-number`). Use `autocomplete="off"` on non-auth fields where password managers shouldn't trigger.
- **Use a meaningful `name`** — browser autofill uses `name`, not `id`.
- **Disable spellcheck on emails, codes, usernames, identifiers**: `spellCheck={false}`.
- **Never block paste** (`onPaste` + `preventDefault`) — it's hostile to password managers and accessibility.
- **`autoFocus` sparingly** — see `accessibility.md`.

## Placeholders

- Show an example pattern, not a label. The label is in the `<Label>`, not the placeholder.
- End with an ellipsis: `"e.g. jane@example.com…"`, `"Search projects…"`.

## Submit & error focus

- Submit button stays **enabled until the request starts** (don't disable on `formState.isValid` — it hides what's wrong). Disable + show spinner only during the in-flight mutation.
- On submission error, **focus the first invalid field** so keyboard users can correct it without re-tabbing. `react-hook-form` does this for client-side validation by default (`shouldFocusError`); for field errors the server returns, call `setError(name, error, { shouldFocus: true })`.

## Click target sizing

Checkbox / radio: the **label and control share a single hit target** — clicking the label toggles the control. Achieved via `htmlFor` matching the input `id`, or by wrapping the control inside the label. No dead zones between them.

## Unsaved-changes guard

For long forms, warn before navigation if the form is dirty: while `formState.isDirty`, register a `beforeunload` handler that calls `preventDefault()`, and remove it when the form is clean. React Router's `useBlocker` covers in-app navigation but only works under a data router (`createBrowserRouter` + `RouterProvider`); under the template's `<BrowserRouter>` it throws, so switch the router first.

---

# react-hook-form + zod

## Basic form

One zod `schema`, `type FormData = z.infer<typeof schema>`, `useForm<FormData>({ resolver: zodResolver(schema), defaultValues })`, `register` on native inputs, and the field structure above for each field.

## Controlled fields (Select, Switch, Checkbox)

Components that don't accept `register()` (anything with `onValueChange` / `onCheckedChange` instead of `onChange`) need `Controller`: pass `field.value` and `field.onChange` to the component's `value` / `onValueChange` (or `checked` / `onCheckedChange`). A date picker field: the `dates` skill's react-hook-form integration.

## Form with mutation + toast (full flow)

Submit through a `useMutation`: on success, `toast.success`, invalidate the list query and `reset()`; on error, `toast.error`. The submit button shows the pending state from `mutation.isPending` (`composition.md` §`Button` has no `isPending`). Call `reset()` only in `onSuccess`, never right after `mutate`, or a failed save wipes the user's input.

## Edit form (pre-fill with existing data)

Pass the item as `defaultValues` (with `?? ""` for nullable text fields). For async-loaded data, call `reset(values)` in an effect once the data arrives.

## Dynamic field arrays (`useFieldArray`)

Key each row by `field.id`, never the index, and register inputs as `` `items.${index}.name` ``. Every button inside a form that does not submit it (add row, remove row) needs `type="button"`, or it submits the form.

## Common zod patterns

Numbers from inputs take `z.coerce.number()` (§Common mistakes); optional text from an emptied input arrives as `""`, not `undefined`.

---

# Multi-step wizards (onboarding, checkout, signup)

Pattern: one accumulated `formData` object, one step index, each step is its own `useForm` with its own zod schema. Only the final step calls the API. Animate step changes with `AnimatePresence mode="wait"` keyed by the step index.

**Wizard rules**:
- Pass `defaultValues` from accumulated `data` on every step so going back restores prior answers.
- Validate only the current step's fields, not the whole wizard.
- Always render a Back button (except step 1). Final step submits to the API; intermediate steps just accumulate.

---

# Patterns to avoid

## Buttons inside inputs — use a flex row

We don't ship `InputGroup`. For a search field with an inline action: `<div className="flex items-center gap-2">` holding the `Input` and a `size="icon"` `Button` with an `aria-label`.

## Don't manually loop `Button` for option sets

For 2–7 mutually exclusive options, build a `ToggleGroup` wrapper rather than rendering buttons with `variant={selected === x ? "default" : "outline"}` — the wrapper tracks state, handles a11y, and is one line at the call site.

## Common mistakes

1. **`z.number()` on `<input type="number">`** — HTML inputs always give strings. Use `z.coerce.number()`.
2. **Forgetting `defaultValues`** — uncontrolled fields start as `undefined`; React then warns when you switch from uncontrolled to controlled. Always set `defaultValues` (per-field or at the form level).
3. **Not disabling submit during mutation** — always `disabled={mutation.isPending}` to prevent double-submit.
4. **Using `space-y-*` between fields** — use `flex flex-col gap-4`; full rule in `styling.md`.
5. **Forgetting `htmlFor` / `id` pairs** — labels must connect to inputs by id for accessibility and for `peer-*` selectors to work.
6. **Using `register()` on `Select`/`Switch`/`Checkbox`** — these emit `onValueChange` / `onCheckedChange`, not `onChange`. Wrap with `<Controller>`.
