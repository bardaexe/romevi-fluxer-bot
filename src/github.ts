// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { createSign } from "node:crypto";
import { log } from "./log.ts";

export type FetchFn = typeof fetch;

export type CheckResult =
  | { status: "contributed"; repos: string[] }
  | { status: "not_contributor" }
  | { status: "error"; reason: string };

export interface Release {
  id: number;
  repo: string;
  tag: string;
  name: string;
  url: string;
  body: string;
  prerelease: boolean;
  draft: boolean;
}

export interface GithubAuth {
  appId?: string;
  installationId?: string;
  privateKey?: string;
  token?: string;
  clientId: string;
  clientSecret: string;
}

const API = "https://api.github.com";
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** The two ways a pull request counts as accepted; each is its own search. */
const ACCEPTED_PULL_REQUEST_QUALIFIERS = ["review:approved", "is:merged"] as const;
/** GitHub's largest search page: enough for any member's accepted pull requests here. */
const SEARCH_PAGE_SIZE = 100;

/** "owner/name" from a search item's `https://api.github.com/repos/owner/name`. */
const repoFromUrl = (url: string | undefined): string => (url ?? "").replace(`${API}/repos/`, "");

export class GitHub {
  private installToken?: { value: string; expires: number };

  constructor(
    private readonly auth: GithubAuth,
    private readonly repos: string[],
    private readonly minPullRequests: number,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** Short-lived JWT for the GitHub App (RS256), used only to mint installation tokens. */
  appJwt(): string {
    const { appId, privateKey } = this.auth;
    if (!appId || !privateKey) throw new Error("GitHub App credentials missing");
    const iat = Math.floor(this.now() / 1000) - 30;
    const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const body = b64u(JSON.stringify({ iat, exp: iat + 9 * 60, iss: appId }));
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey);
    return `${head}.${body}.${b64u(sig)}`;
  }

  /** Token used to read the (private) repos. */
  async repoToken(): Promise<string> {
    if (this.auth.token) return this.auth.token;
    if (this.installToken && this.installToken.expires - 60_000 > this.now()) return this.installToken.value;
    const res = await this.fetchFn(`${API}/app/installations/${this.auth.installationId}/access_tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.appJwt()}`, ...this.headers() },
    });
    if (!res.ok) throw new Error(`installation token request failed: ${res.status}`);
    const j = (await res.json()) as { token: string; expires_at: string };
    this.installToken = { value: j.token, expires: Date.parse(j.expires_at) };
    return j.token;
  }

  private headers(): Record<string, string> {
    return {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "romevi-fluxer-bot",
    };
  }

  private async get(path: string): Promise<Response> {
    const token = await this.repoToken();
    return this.fetchFn(`${API}${path}`, { headers: { Authorization: `Bearer ${token}`, ...this.headers() } });
  }

  /**
   * Has this GitHub user opened at least `minPullRequests` pull requests in the configured repos
   * that were accepted: approved in a review, or merged (a maintainer merging is acceptance even
   * without a formal review)? Commits alone do not count. Never throws: failures become status
   * "error" so that callers keep the current role state instead of stripping it because of an
   * outage.
   */
  async checkContributor(login: string): Promise<CheckResult> {
    const accepted = new Map<number, string>();
    const scope = this.repos.map((repo) => `repo:${repo}`).join(" ");
    for (const acceptance of ACCEPTED_PULL_REQUEST_QUALIFIERS) {
      const query = `is:pr author:${login} ${acceptance} ${scope}`;
      try {
        const res = await this.get(
          `/search/issues?q=${encodeURIComponent(query)}&per_page=${SEARCH_PAGE_SIZE}`,
        );
        if (!res.ok) {
          log.warn("github pull request check failed", { acceptance, status: res.status });
          return { status: "error", reason: `pull request search (${acceptance}): HTTP ${res.status}` };
        }
        const found = (await res.json()) as { items?: { id: number; repository_url?: string }[] };
        for (const item of found.items ?? []) {
          accepted.set(item.id, repoFromUrl(item.repository_url));
        }
      } catch (e) {
        log.warn("github pull request check threw", { acceptance, error: e });
        return { status: "error", reason: `pull request search (${acceptance}): ${(e as Error).message}` };
      }
    }
    if (accepted.size >= this.minPullRequests) {
      return { status: "contributed", repos: [...new Set(accepted.values())].filter(Boolean).sort() };
    }
    return { status: "not_contributor" };
  }

  /** Look up the current login for a stable numeric id (logins can be renamed). */
  async loginForId(githubId: number): Promise<string | null> {
    const res = await this.get(`/user/${githubId}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`user lookup failed: ${res.status}`);
    return ((await res.json()) as { login: string }).login;
  }

  // ---------- OAuth web flow (identity only, no scopes) ----------

  authorizeUrl(state: string, redirectUri: string): string {
    const u = new URL("https://github.com/login/oauth/authorize");
    u.searchParams.set("client_id", this.auth.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("state", state);
    u.searchParams.set("allow_signup", "false");
    return u.toString();
  }

  /** Exchanges the code and returns who the user is. The user token is discarded immediately. */
  async identify(code: string, redirectUri: string): Promise<{ id: number; login: string }> {
    const tokRes = await this.fetchFn("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "romevi-fluxer-bot" },
      body: JSON.stringify({
        client_id: this.auth.clientId,
        client_secret: this.auth.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const tok = (await tokRes.json()) as { access_token?: string; error?: string };
    if (!tokRes.ok || !tok.access_token) throw new Error(`oauth exchange failed: ${tok.error ?? tokRes.status}`);
    const res = await this.fetchFn(`${API}/user`, {
      headers: { Authorization: `Bearer ${tok.access_token}`, ...this.headers() },
    });
    if (!res.ok) throw new Error(`user request failed: ${res.status}`);
    const u = (await res.json()) as { id: number; login: string };
    return { id: u.id, login: u.login };
  }

  // ---------- releases ----------

  async listReleases(repo: string): Promise<Release[]> {
    const res = await this.get(`/repos/${repo}/releases?per_page=10`);
    if (!res.ok) throw new Error(`${repo} releases: HTTP ${res.status}`);
    const rows = (await res.json()) as Array<{
      id: number; tag_name: string; name: string | null; html_url: string; body: string | null;
      prerelease: boolean; draft: boolean;
    }>;
    return rows.map((r) => ({
      id: r.id, repo, tag: r.tag_name, name: r.name || r.tag_name, url: r.html_url,
      body: r.body ?? "", prerelease: r.prerelease, draft: r.draft,
    }));
  }
}
