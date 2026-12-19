// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import type { Store } from "./db.ts";
import type { FluxerApi } from "./fluxer.ts";
import type { CheckResult } from "./github.ts";
import { log } from "./log.ts";

export interface ContributionChecker {
  checkContributor(login: string): Promise<CheckResult>;
  loginForId?(githubId: number): Promise<string | null>;
}

export type SyncOutcome =
  | { status: "granted"; repos: string[] }
  | { status: "kept"; repos: string[] } // already had the role, still qualifies
  | { status: "revoked" }
  | { status: "none" } // not a contributor, did not have the role
  | { status: "error"; reason: string } // role left untouched
  | { status: "not_member" } // user is not in the guild
  | { status: "not_linked" };

export class ContributorService {
  constructor(
    private readonly guildId: string,
    private readonly roleId: string,
    private readonly store: Store,
    private readonly github: ContributionChecker,
    private readonly fluxer: FluxerApi,
  ) {}

  /** Check the linked GitHub account of one member and make the role match the result. */
  async sync(userId: string, opts: { refreshLogin?: boolean } = {}): Promise<SyncOutcome> {
    const link = this.store.getLink(userId);
    if (!link) return { status: "not_linked" };

    let login = link.github_login;
    if (opts.refreshLogin && this.github.loginForId) {
      try {
        const current = await this.github.loginForId(link.github_id);
        if (current && current !== login) {
          this.store.setLogin(userId, current);
          login = current;
        }
      } catch (e) {
        log.warn("login refresh failed", { userId, error: e });
      }
    }

    const result = await this.github.checkContributor(login);
    if (result.status === "error") return { status: "error", reason: result.reason };

    let member: { roles: string[] } | null;
    try {
      member = await this.fluxer.getMember(this.guildId, userId);
    } catch (e) {
      return { status: "error", reason: (e as Error).message };
    }
    if (!member) return { status: "not_member" };

    const has = member.roles.includes(this.roleId);
    const qualifies = result.status === "contributed";
    try {
      if (qualifies && !has) await this.fluxer.addRole(this.guildId, userId, this.roleId);
      if (!qualifies && has) await this.fluxer.removeRole(this.guildId, userId, this.roleId);
    } catch (e) {
      return { status: "error", reason: (e as Error).message };
    }
    this.store.setResult(userId, qualifies);
    log.info("role synced", { userId, login, qualifies, had: has });

    if (qualifies) return has ? { status: "kept", repos: result.repos } : { status: "granted", repos: result.repos };
    return has ? { status: "revoked" } : { status: "none" };
  }

  /** Remove the link and the role. Returns false when nothing was linked. */
  async unlink(userId: string): Promise<boolean> {
    const link = this.store.getLink(userId);
    if (!link) return false;
    try {
      const member = await this.fluxer.getMember(this.guildId, userId);
      if (member?.roles.includes(this.roleId)) await this.fluxer.removeRole(this.guildId, userId, this.roleId);
    } catch (e) {
      // Do not drop the link if the role could not be removed; the user can retry.
      log.error("unlink: role removal failed", { userId, error: e });
      throw e;
    }
    this.store.deleteLink(userId);
    return true;
  }

  /** Periodic pass over every link. Members who left are unlinked. */
  async recheckAll(): Promise<{ checked: number; changed: number; errors: number; removed: number }> {
    const stats = { checked: 0, changed: 0, errors: 0, removed: 0 };
    for (const link of this.store.allLinks()) {
      const out = await this.sync(link.fluxer_user_id, { refreshLogin: true });
      stats.checked++;
      if (out.status === "granted" || out.status === "revoked") stats.changed++;
      if (out.status === "error") stats.errors++;
      if (out.status === "not_member") {
        this.store.deleteLink(link.fluxer_user_id);
        stats.removed++;
      }
    }
    log.info("recheck finished", stats);
    return stats;
  }
}
