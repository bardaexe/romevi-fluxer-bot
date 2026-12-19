// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { log } from "./log.ts";
import type { FetchFn } from "./github.ts";

export interface FluxerApi {
  getMember(guildId: string, userId: string): Promise<{ roles: string[] } | null>;
  addRole(guildId: string, userId: string, roleId: string): Promise<void>;
  removeRole(guildId: string, userId: string, roleId: string): Promise<void>;
  sendMessage(channelId: string, content: string, replyTo?: string): Promise<void>;
  deleteMessage(channelId: string, messageId: string): Promise<void>;
  /** The id of the direct-message channel with a user, opening it if needed. */
  openDm(userId: string): Promise<string>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class FluxerRest implements FluxerApi {
  constructor(
    private readonly base: string,
    private readonly token: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  async gatewayUrl(): Promise<string | null> {
    try {
      const res = await this.request("GET", "/gateway/bot");
      if (!res.ok) return null;
      return ((await res.json()) as { url?: string }).url ?? null;
    } catch {
      return null;
    }
  }

  async me(): Promise<{ id: string; username: string }> {
    const res = await this.request("GET", "/users/@me");
    if (!res.ok) throw new Error(`GET /users/@me failed: ${res.status}`);
    return (await res.json()) as { id: string; username: string };
  }

  /** Request with 429 handling (waits retry_after from the body, per the rate limit docs). */
  async request(method: string, path: string, body?: unknown, attempt = 0): Promise<Response> {
    const res = await this.fetchFn(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${this.token}`,
        "User-Agent": "romevi-fluxer-bot",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && attempt < 5) {
      let wait = Number(res.headers.get("retry-after") ?? 1) * 1000;
      try {
        const j = (await res.clone().json()) as { retry_after?: number };
        if (typeof j.retry_after === "number") wait = Math.ceil(j.retry_after * 1000);
      } catch { /* header value is fine */ }
      log.warn("fluxer rate limited", { path, waitMs: wait });
      await sleep(wait + 50);
      return this.request(method, path, body, attempt + 1);
    }
    return res;
  }

  private async must(res: Response, what: string): Promise<void> {
    if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status}`);
  }

  async getMember(guildId: string, userId: string) {
    const res = await this.request("GET", `/guilds/${guildId}/members/${userId}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`get member failed: HTTP ${res.status}`);
    const j = (await res.json()) as { roles?: string[] };
    return { roles: j.roles ?? [] };
  }

  async addRole(guildId: string, userId: string, roleId: string) {
    await this.must(await this.request("PUT", `/guilds/${guildId}/members/${userId}/roles/${roleId}`), "add role");
  }

  async removeRole(guildId: string, userId: string, roleId: string) {
    await this.must(await this.request("DELETE", `/guilds/${guildId}/members/${userId}/roles/${roleId}`), "remove role");
  }

  async sendMessage(channelId: string, content: string, replyTo?: string) {
    const body: Record<string, unknown> = { content: content.slice(0, 1900) };
    if (replyTo) body.message_reference = { message_id: replyTo, channel_id: channelId };
    await this.must(await this.request("POST", `/channels/${channelId}/messages`, body), "send message");
  }

  async deleteMessage(channelId: string, messageId: string) {
    await this.must(await this.request("DELETE", `/channels/${channelId}/messages/${messageId}`), "delete message");
  }

  async openDm(userId: string) {
    const res = await this.request("POST", "/users/@me/channels", { recipient_id: userId });
    await this.must(res, "open direct message");
    const channel = (await res.json()) as { id?: string };
    if (!channel.id) throw new Error("open direct message failed: no channel id");
    return channel.id;
  }
}

// ---------------- Gateway ----------------

export interface IncomingMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  content: string;
  author: { id: string; bot?: boolean };
  member?: { roles?: string[] };
}

export interface GatewayHandlers {
  onMessage(m: IncomingMessage): void;
  onReady?(): void;
}

/** Minimal JSON gateway client: hello, heartbeat, identify, dispatch, reconnect with backoff. */
export class Gateway {
  private ws?: WebSocket;
  private seq: number | null = null;
  private hb?: ReturnType<typeof setInterval>;
  private stopped = false;
  private backoff = 1000;
  selfId?: string;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly handlers: GatewayHandlers,
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.hb) clearInterval(this.hb);
    this.ws?.close(1000);
  }

  private connect(): void {
    const u = new URL(this.url);
    u.searchParams.set("v", "1");
    u.searchParams.set("encoding", "json");
    const ws = new WebSocket(u.toString());
    this.ws = ws;
    ws.addEventListener("message", (ev) => this.onFrame(String(ev.data)));
    ws.addEventListener("close", (ev) => {
      if (this.hb) clearInterval(this.hb);
      log.warn("gateway closed", { code: ev.code });
      if (this.stopped) return;
      // 4004 would mean a bad token: retrying is pointless but harmless; back off hard.
      const delay = ev.code === 4004 ? 60_000 : this.backoff;
      this.backoff = Math.min(this.backoff * 2, 60_000);
      setTimeout(() => this.connect(), delay);
    });
    ws.addEventListener("error", () => log.warn("gateway socket error"));
  }

  private send(op: number, d: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }));
  }

  private onFrame(raw: string): void {
    let f: { op: number; d: any; s?: number | null; t?: string };
    try {
      f = JSON.parse(raw);
    } catch {
      log.warn("gateway sent a frame that is not JSON (compression?)");
      return;
    }
    if (typeof f.s === "number") this.seq = f.s;
    switch (f.op) {
      case 10: // Hello
        if (this.hb) clearInterval(this.hb);
        this.hb = setInterval(() => this.send(1, this.seq), f.d.heartbeat_interval);
        this.send(2, {
          token: this.token, // raw token, no "Bot " prefix on the gateway
          properties: { os: process.platform, browser: "romevi-fluxer-bot", device: "server" },
        });
        break;
      case 1:
        this.send(1, this.seq);
        break;
      case 7: // reconnect requested
      case 9: // invalid session
        this.ws?.close(4000);
        break;
      case 0:
        if (f.t === "READY") {
          this.backoff = 1000;
          this.selfId = f.d?.user?.id;
          log.info("gateway ready", { selfId: this.selfId });
          this.handlers.onReady?.();
        } else if (f.t === "MESSAGE_CREATE") {
          this.handlers.onMessage(f.d as IncomingMessage);
        }
        break;
    }
  }
}
