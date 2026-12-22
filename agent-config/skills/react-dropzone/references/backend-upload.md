# Backend upload — receive and store files (NestJS)

The backend has no multer / multipart parser wired in, and this platform stores everything through `node:sqlite` + the `data/` directory. **Send files as base64 in a JSON body** — it needs no extra dependency, goes through the normal `@Body()` pipeline, and is the right fit for the dashboard-scale files these apps handle. (Reach for streaming multipart only for very large files, which is out of scope here.)

## Frontend — encode to base64 and POST JSON

Read each file with `FileReader.readAsDataURL`, keep the part after the comma, and send `{ files: [{ name, data }] }` to `POST /api/uploads` from a `useMutation` (the `data-fetching` skill) that invalidates the list query on success. Base64 grows a file by a third, and the template's `main.ts` caps a request body at 25 MB, so keep a batch under about 18 MB.

## Backend — decode and write (NestJS controller)

Follow the module + controller + service split from the `nestjs-api` skill. Write each decoded file (`Buffer.from(data, "base64")`) under `data/uploads/` with a generated name (`nanoid()`, plus an extension only when it is purely alphanumeric), never the client's file name, which can climb out of the folder. Add the `GET` route that serves `/api/uploads/<filename>` back, and answer the `POST` with each file's `id` and `path`.

Persist the returned `path` (and any metadata) in a `node:sqlite` table if the files need to survive and be listed later — see the `sqlite` skill for the migration and `DatabaseService`.
