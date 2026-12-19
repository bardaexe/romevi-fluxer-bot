// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { readFileSync } from "node:fs";

export interface Config {
  fluxerToken: string;
  guildId: string;
  contributorRoleId: string;
  commandChannelId?: string;
  adminRoleIds: string[];
  adminUserIds: string[];
  releaseChannelId?: string;
  apiBase: string;
  gatewayUrl: string;
  prefix: string;
  repos: string[];
  minPullRequests: number;
  github: {
    appId?: string;
    installationId?: string;
    privateKey?: string;
    token?: string;
    clientId: string;
    clientSecret: string;
  };
  publicUrl: string;
  port: number;
  databasePath: string;
  recheckMinutes: number;
  releasePollMinutes: number;
  logLevel: string;
}

const list = (v: string | undefined): string[] =>
  (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/**
 * A PEM key as a host's variable field gives it back: line breaks may be real, written as `\n`,
 * or both (a pasted file with `\n` added), and may carry `\r`. Blank lines inside a PEM make
 * the key unreadable, so every line is trimmed and empty ones dropped.
 */
export function normalizePem(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const lines = value
    .replace(/\\n/g, "\n")
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length ? `${lines.join("\n")}\n` : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing: string[] = [];
  const req = (k: string): string => {
    const v = env[k]?.trim();
    if (!v) missing.push(k);
    return v ?? "";
  };

  let privateKey = normalizePem(env.GITHUB_APP_PRIVATE_KEY);
  if (!privateKey && env.GITHUB_APP_PRIVATE_KEY_PATH) {
    privateKey = normalizePem(readFileSync(env.GITHUB_APP_PRIVATE_KEY_PATH, "utf8"));
  }

  const cfg: Config = {
    fluxerToken: req("FLUXER_BOT_TOKEN"),
    guildId: req("FLUXER_GUILD_ID"),
    contributorRoleId: req("FLUXER_CONTRIBUTOR_ROLE_ID"),
    commandChannelId: env.FLUXER_COMMAND_CHANNEL_ID?.trim() || undefined,
    adminRoleIds: list(env.FLUXER_ADMIN_ROLE_IDS),
    adminUserIds: list(env.FLUXER_ADMIN_USER_IDS),
    releaseChannelId: env.FLUXER_RELEASE_CHANNEL_ID?.trim() || undefined,
    apiBase: (env.FLUXER_API_BASE?.trim() || "https://api.fluxer.app/v1").replace(/\/+$/, ""),
    gatewayUrl: env.FLUXER_GATEWAY_URL?.trim() || "wss://gateway.fluxer.app",
    prefix: env.FLUXER_COMMAND_PREFIX || "!",
    repos: list(env.GITHUB_REPOS),
    minPullRequests: Math.max(1, Number(env.CONTRIBUTOR_MIN_PULL_REQUESTS ?? 1) || 1),
    github: {
      appId: env.GITHUB_APP_ID?.trim() || undefined,
      installationId: env.GITHUB_APP_INSTALLATION_ID?.trim() || undefined,
      privateKey,
      token: env.GITHUB_TOKEN?.trim() || undefined,
      clientId: req("GITHUB_CLIENT_ID"),
      clientSecret: req("GITHUB_CLIENT_SECRET"),
    },
    publicUrl: (env.PUBLIC_URL?.trim() || "http://localhost:8080").replace(/\/+$/, ""),
    port: Number(env.PORT ?? 8080) || 8080,
    databasePath: env.DATABASE_PATH?.trim() || "./data/bot.sqlite",
    recheckMinutes: Math.max(5, Number(env.RECHECK_INTERVAL_MINUTES ?? 360) || 360),
    releasePollMinutes: Math.max(1, Number(env.RELEASE_POLL_MINUTES ?? 15) || 15),
    logLevel: env.LOG_LEVEL?.trim() || "info",
  };

  if (cfg.repos.length === 0) missing.push("GITHUB_REPOS");
  for (const r of cfg.repos) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`GITHUB_REPOS entry is not owner/name: ${r}`);
  }
  const hasApp = cfg.github.appId && cfg.github.installationId && cfg.github.privateKey;
  if (!hasApp && !cfg.github.token) {
    missing.push("GITHUB_APP_ID+GITHUB_APP_INSTALLATION_ID+private key (or GITHUB_TOKEN)");
  }
  if (missing.length) throw new Error(`Missing configuration: ${missing.join(", ")}`);
  return cfg;
}
