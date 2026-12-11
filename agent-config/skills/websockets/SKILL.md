---
name: websockets
description: Real-time communication over WebSockets with a NestJS gateway. Use when the app needs live updates, chat, notifications, presence, collaborative editing, multiplayer state, or any server-pushed data — anything where polling would be too slow or wasteful.
---

# WebSockets

The platform proxies WebSocket upgrades end-to-end and keeps the app running while connections are open. Everything is preconfigured: `main.ts` registers the `WsAdapter`, and the Vite proxy forwards upgrades for paths under `/api`.

Two rules the setup depends on:

- **The gateway path must start with `/api`** (e.g. `/api/ws`). Gateways bypass the NestJS global prefix, so set it explicitly — any other prefix never reaches the backend.
- **Connect from the frontend on the same origin** — never hardcode a host or port.

## Server — gateway

A gateway is a provider like any service. Messages are JSON frames of the shape `{ "event": "...", "data": ... }`; `@SubscribeMessage("event")` routes on the `event` field, and a returned `{ event, data }` object is sent back to the sender.

```typescript
import { OnGatewayConnection, SubscribeMessage, MessageBody, WebSocketGateway } from "@nestjs/websockets"
import { WebSocket } from "ws"

@WebSocketGateway({ path: "/api/ws" })
export class ChatGateway implements OnGatewayConnection {
  handleConnection(client: WebSocket) {
    client.send(JSON.stringify({ event: "history", data: [] }))
  }

  @SubscribeMessage("message")
  onMessage(@MessageBody() body: { text: string }) {
    return { event: "ack", data: body }
  }
}
```

To broadcast, keep connected clients in a `Set<WebSocket>` (add in `handleConnection`, delete in `handleDisconnect`) and send each one whose `readyState === WebSocket.OPEN`.

Register it as a provider of a module listed in `app.module.ts`, same as any service.

The app runs as a single process, so in-memory state (connected clients, recent messages, presence) is correct and simple — no external broker needed. Memory does not survive an app restart; persist anything that must outlive one to SQLite and replay it on connection.

To push server-initiated events (from a schedule, another service, an LLM stream), inject the gateway and call its broadcast method.

## Frontend — hook with reconnect

Open the socket on the page's own origin:

```typescript
new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`)
```

Always reconnect on close, after a short delay, and stop retrying once the component unmounts — the connection drops on backend restarts (every backend file save in dev) and network blips. Re-sync state from the server after each reconnect (like the `history` frame above) rather than assuming continuity.

## When NOT to use WebSockets

- One-way streaming of a single response (e.g. LLM output) — plain HTTP streaming is simpler.
- Data that changes rarely — fetch on demand or poll with react-query's `refetchInterval`.
