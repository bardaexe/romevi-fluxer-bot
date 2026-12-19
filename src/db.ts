// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomBytes } from "node:crypto";

export interface LinkRow {
  fluxer_user_id: string;
  github_id: number;
  github_login: string;
  linked_at: number;
  contributor: number; // 0/1: last known result
  last_checked: number | null;
}

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS links (
        fluxer_user_id TEXT PRIMARY KEY,
        github_id INTEGER NOT NULL UNIQUE,
        github_login TEXT NOT NULL,
        linked_at INTEGER NOT NULL,
        contributor INTEGER NOT NULL DEFAULT 0,
        last_checked INTEGER
      );
      CREATE TABLE IF NOT EXISTS pending_codes (
        code_hash TEXT PRIMARY KEY,
        github_id INTEGER NOT NULL,
        github_login TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_states (
        state_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS releases_seen (
        repo TEXT PRIMARY KEY,
        last_release_id INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  purgeExpired(now = Date.now()): void {
    this.db.prepare("DELETE FROM pending_codes WHERE expires_at < ?").run(now);
    this.db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").run(now);
  }

  // --- OAuth state (single use) ---
  createState(ttlMs = 10 * 60_000, now = Date.now()): string {
    const state = randomBytes(24).toString("base64url");
    this.db.prepare("INSERT INTO oauth_states VALUES (?, ?)").run(sha256(state), now + ttlMs);
    return state;
  }

  consumeState(state: string, now = Date.now()): boolean {
    const r = this.db
      .prepare("DELETE FROM oauth_states WHERE state_hash = ? AND expires_at >= ?")
      .run(sha256(state), now);
    return Number(r.changes) === 1;
  }

  // --- one-time link codes ---
  createCode(githubId: number, githubLogin: string, ttlMs = 10 * 60_000, now = Date.now()): string {
    // Unambiguous alphabet, 10 chars ~ 50 bits.
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = randomBytes(10);
    let code = "";
    for (const b of bytes) code += alphabet[b % alphabet.length];
    this.db
      .prepare("INSERT INTO pending_codes VALUES (?, ?, ?, ?)")
      .run(sha256(code), githubId, githubLogin, now + ttlMs);
    return code;
  }

  consumeCode(code: string, now = Date.now()): { githubId: number; githubLogin: string } | null {
    const hash = sha256(code.trim().toUpperCase());
    const row = this.db
      .prepare("SELECT github_id, github_login, expires_at FROM pending_codes WHERE code_hash = ?")
      .get(hash) as { github_id: number; github_login: string; expires_at: number } | undefined;
    if (!row) return null;
    this.db.prepare("DELETE FROM pending_codes WHERE code_hash = ?").run(hash);
    if (row.expires_at < now) return null;
    return { githubId: row.github_id, githubLogin: row.github_login };
  }

  // --- links ---
  getLink(userId: string): LinkRow | undefined {
    return this.db.prepare("SELECT * FROM links WHERE fluxer_user_id = ?").get(userId) as LinkRow | undefined;
  }

  getLinkByGithub(githubId: number): LinkRow | undefined {
    return this.db.prepare("SELECT * FROM links WHERE github_id = ?").get(githubId) as LinkRow | undefined;
  }

  allLinks(): LinkRow[] {
    return this.db.prepare("SELECT * FROM links ORDER BY linked_at").all() as unknown as LinkRow[];
  }

  upsertLink(userId: string, githubId: number, githubLogin: string, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO links (fluxer_user_id, github_id, github_login, linked_at, contributor, last_checked)
         VALUES (?, ?, ?, ?, 0, NULL)
         ON CONFLICT(fluxer_user_id) DO UPDATE SET github_id = excluded.github_id,
           github_login = excluded.github_login, linked_at = excluded.linked_at,
           contributor = 0, last_checked = NULL`,
      )
      .run(userId, githubId, githubLogin, now);
  }

  setResult(userId: string, contributor: boolean, now = Date.now()): void {
    this.db
      .prepare("UPDATE links SET contributor = ?, last_checked = ? WHERE fluxer_user_id = ?")
      .run(contributor ? 1 : 0, now, userId);
  }

  setLogin(userId: string, login: string): void {
    this.db.prepare("UPDATE links SET github_login = ? WHERE fluxer_user_id = ?").run(login, userId);
  }

  deleteLink(userId: string): boolean {
    return Number(this.db.prepare("DELETE FROM links WHERE fluxer_user_id = ?").run(userId).changes) === 1;
  }

  // --- releases ---
  getLastRelease(repo: string): number | undefined {
    const r = this.db.prepare("SELECT last_release_id FROM releases_seen WHERE repo = ?").get(repo) as
      | { last_release_id: number }
      | undefined;
    return r?.last_release_id;
  }

  setLastRelease(repo: string, id: number): void {
    this.db
      .prepare(
        "INSERT INTO releases_seen VALUES (?, ?) ON CONFLICT(repo) DO UPDATE SET last_release_id = excluded.last_release_id",
      )
      .run(repo, id);
  }
}
