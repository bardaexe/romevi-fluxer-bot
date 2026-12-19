// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import type { FluxerApi, IncomingMessage } from "../src/fluxer.ts";

export class FakeFluxer implements FluxerApi {
  members = new Map<string, string[]>();
  sent: { channel: string; content: string; replyTo?: string }[] = [];
  deleted: string[] = [];
  failAdd = false;
  async getMember(_g: string, u: string) {
    const r = this.members.get(u);
    return r ? { roles: [...r] } : null;
  }
  async addRole(_g: string, u: string, role: string) {
    if (this.failAdd) throw new Error("boom");
    this.members.get(u)!.push(role);
  }
  async removeRole(_g: string, u: string, role: string) {
    this.members.set(u, this.members.get(u)!.filter((r) => r !== role));
  }
  async sendMessage(channel: string, content: string, replyTo?: string) {
    this.sent.push({ channel, content, replyTo });
  }
  async deleteMessage(_c: string, m: string) {
    this.deleted.push(m);
  }
  dmClosed = false;
  async openDm(userId: string) {
    if (this.dmClosed) throw new Error("open direct message failed: HTTP 403");
    return `dm-${userId}`;
  }
}

export const msg = (content: string, author = "u1", extra: Partial<IncomingMessage> = {}): IncomingMessage => ({
  id: "m" + Math.random().toString(36).slice(2),
  channel_id: "c1",
  guild_id: "g1",
  content,
  author: { id: author },
  ...extra,
});

/** Builds a fetch mock from a route table keyed "METHOD url-substring". */
export function mockFetch(routes: Record<string, (url: string, init?: RequestInit) => Response | object>) {
  const calls: { method: string; url: string; init?: RequestInit }[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, init });
    for (const [key, h] of Object.entries(routes)) {
      const [m, frag] = key.split(" ", 2) as [string, string];
      if (m === method && url.includes(frag)) {
        const r = h(url, init);
        return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
      }
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fn, calls };
}
