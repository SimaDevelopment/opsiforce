---
name: data-export
description: Export App data from the browser as CSV or JSON downloads, clipboard copies, or print-friendly views. Use when the user wants a download or export button, to copy data, or a printable page. Word, Excel, PowerPoint and PDF deliverables are `document-generation`.
---

# Data Export — CSV, JSON, Print

No additional packages required: build downloads with the browser's `Blob`, `URL.createObjectURL` and a temporary `<a download>`.

## Rules

- **Escape every CSV value**: wrap a value that holds a comma, a double quote or a newline in double quotes, and double each quote inside it. Commas and quotes in data otherwise break the file.
- **Type the row parameter generically** (`<T extends object>(rows: T[], columns: (keyof T & string)[])`), not `Record<string, unknown>[]`: an interface-typed row is not assignable to a `Record`, so that signature rejects the App's own row types.
- **Revoke the object URL** with `URL.revokeObjectURL(url)` after the click, or the blob leaks.
- **Large datasets (10k+ rows) are generated on the backend**: an endpoint sends the CSV with `Content-Type: text/csv` and `Content-Disposition: attachment; filename=...`, and the frontend links to it with a plain `<a href="/api/..." download>`, so the browser never holds the whole set.
- **Print**: a Print button calls `window.print()`; add a `@media print` block in `index.css` that hides navigation, buttons and anything marked `no-print`, and forces a white background with black text.
- **Copy to clipboard** with `navigator.clipboard.writeText`, then confirm with a toast.
