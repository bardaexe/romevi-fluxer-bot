// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Store } from "./db.ts";
import { sha256 } from "./db.ts";
import { log } from "./log.ts";

export interface Identifier {
  authorizeUrl(state: string, redirectUri: string): string;
  identify(code: string, redirectUri: string): Promise<{ id: number; login: string }>;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${esc(title)}</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
  `<h1>${esc(title)}</h1>${body}</body>`;

export function createWeb(
  publicUrl: string,
  store: Store,
  gh: Identifier,
  prefix: string,
): Server {
  const redirectUri = `${publicUrl}/github/callback`;
  const secure = publicUrl.startsWith("https://");

  const cookieOf = (req: IncomingMessage, name: string) =>
    /* eslint-disable-next-line */
    (req.headers.cookie ?? "").split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1];

  return createServer(async (req, res) => {
    const send = (status: number, html: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        ...headers,
      });
      res.end(html);
    };
    try {
      const url = new URL(req.url ?? "/", publicUrl);
      if (url.pathname === "/health") return send(200, "ok");

      if (url.pathname === "/github/login") {
        store.purgeExpired();
        const state = store.createState();
        res.writeHead(302, {
          Location: gh.authorizeUrl(state, redirectUri),
          "Set-Cookie": `rv_state=${sha256(state)}; HttpOnly; SameSite=Lax; Path=/github; Max-Age=600${secure ? "; Secure" : ""}`,
          "Cache-Control": "no-store",
        });
        return void res.end();
      }

      if (url.pathname === "/github/callback") {
        const state = url.searchParams.get("state") ?? "";
        const code = url.searchParams.get("code") ?? "";
        const cookieOk = cookieOf(req, "rv_state") === sha256(state);
        if (!state || !code || !cookieOk || !store.consumeState(state)) {
          return send(400, page("Link expired", `<p>This sign-in link is invalid or expired. Go back to Fluxer and run <code>${esc(prefix)}link</code> again.</p>`));
        }
        const who = await gh.identify(code, redirectUri);
        const mine = store.createCode(who.id, who.login);
        return send(
          200,
          page(
            "Almost done",
            `<p>Signed in as <b>${esc(who.login)}</b>.</p><p>Your code (valid 10 minutes, single use):</p>` +
              `<p style="font-size:2rem;letter-spacing:.2em;font-family:monospace">${esc(mine)}</p>` +
              `<p>Send <code>${esc(prefix)}verify ${esc(mine)}</code> in your direct message with the bot on Fluxer. Do not share this code.</p>`,
          ),
          { "Set-Cookie": "rv_state=; Max-Age=0; Path=/github" },
        );
      }
      send(404, page("Not found", "<p>Nothing here.</p>"));
    } catch (e) {
      log.error("web error", { error: e });
      send(500, page("Error", "<p>Something went wrong. Try again.</p>"));
    }
  });
}
