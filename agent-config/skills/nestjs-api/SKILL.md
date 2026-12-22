---
name: nestjs-api
description: Create NestJS API endpoints with controllers, services, and modules. Use when adding API routes, backend features, validation, or any backend code change. This is the backend framework — every API change should follow NestJS patterns.
---

# NestJS API Development

The backend uses NestJS with the Fastify adapter. All routes are prefixed with `/api` (set in `main.ts`). For real-time features (live updates, chat, server push) see the `websockets` skill.

## Module pattern — every feature needs 3 files

Each feature is a folder with a module, a controller (HTTP) and a service (logic and database). Copy the shape of `backend/src/items/`: `items.module.ts`, `items.controller.ts` (routes, `ParseIntPipe`, `BadRequestException`) and `items.service.ts` (`DatabaseService` queries, `NotFoundException`, a `COALESCE` update).

Name every column an update may touch — never build SQL from the request body's keys, which lets a client write any column. Register every new module in `app.module.ts` — the single most common mistake.

## DatabaseService methods

`queryAll`, `queryOne`, `run` and `exec` are the whole API — the `sqlite` skill has their signatures and transactions.

## Key decorators

- `@Controller("path")` — route prefix
- `@Get()`, `@Post()`, `@Put()`, `@Delete()` — HTTP methods
- `@Param("name", ParseIntPipe)` — URL params with type coercion
- `@Body()` — request body
- `@Query("name")` — query string params

## Exceptions

- `NotFoundException` → 404
- `BadRequestException` → 400
- `UnauthorizedException` → 401
- `ForbiddenException` → 403
- `ConflictException` → 409
