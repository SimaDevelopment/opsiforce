---
name: react-dropzone
description: File uploads with drag-and-drop using react-dropzone — the drop zone, previews, validation errors, and sending the file to the App's backend and storing it. Use whenever users upload files, images, documents, or any binary data.
---

# react-dropzone — File Upload

## Drop zone component

Pass `accept`, `maxSize` and `maxFiles` to `useDropzone`, style the zone from `isDragActive`, and show `fileRejections[0].errors[0].message` under it so a refused file is never silent.

## Image preview with remove

Create each preview URL with `URL.createObjectURL` once per file, not in render, and release it with `URL.revokeObjectURL` when the file is removed or the component unmounts.

## Upload to backend

Many drop zones are client-only (preview, then hand the `File[]` to another component). **When the uploaded file must reach the backend, Read references/backend-upload.md** for the base64-JSON receive-and-store endpoint (frontend `useMutation` + NestJS controller writing to `data/uploads/`).

## Common accept configurations

`accept` maps a MIME type to its extensions, e.g. `{ "application/pdf": [".pdf"] }`.
