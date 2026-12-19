// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import type { Store } from "./db.ts";
import type { IncomingMessage } from "./fluxer.ts";
import type { FluxerApi } from "./fluxer.ts";
import type { ContributorService, SyncOutcome } from "./service.ts";
import { log } from "./log.ts";

export interface CommandConfig {
  prefix: string;
  guildId: string;
  commandChannelId?: string;
  adminRoleIds: string[];
  adminUserIds: string[];
  publicUrl: string;
  repos: string[];
}

const CODE_RE = /^[A-Za-z0-9]{10}$/;

export class CommandHandler {
  private attempts = new Map<string, number[]>();

  constructor(
    private readonly cfg: CommandConfig,
    private readonly store: Store,
    private readonly service: ContributorService,
    private readonly fluxer: FluxerApi,
    private readonly selfId: () => string | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** At most 5 verify attempts per user per 10 minutes. */
  private throttled(userId: string): boolean {
    const t = this.now();
    const recent = (this.attempts.get(userId) ?? []).filter((x) => t - x < 10 * 60_000);
    recent.push(t);
    this.attempts.set(userId, recent);
    return recent.length > 5;
  }

  isAdmin(m: IncomingMessage): boolean {
    if (this.cfg.adminUserIds.includes(m.author.id)) return true;
    return (m.member?.roles ?? []).some((r) => this.cfg.adminRoleIds.includes(r));
  }

  async handle(m: IncomingMessage): Promise<void> {
    if (m.author.bot || m.author.id === this.selfId()) return;
    // A direct message has no community; the linking commands work there too, so a member's
    // code never has to be posted in a channel. Everything else needs the community's channel.
    const direct = !m.guild_id;
    if (!direct && m.guild_id !== this.cfg.guildId) return;
    if (!direct && this.cfg.commandChannelId && m.channel_id !== this.cfg.commandChannelId) return;
    if (!m.content.startsWith(this.cfg.prefix)) return;

    const [cmd = "", ...args] = m.content.slice(this.cfg.prefix.length).trim().split(/\s+/);
    const reply = (text: string) =>
      this.fluxer.sendMessage(m.channel_id, text, m.id).catch((e) => log.error("reply failed", { error: e }));

    try {
      switch (cmd.toLowerCase()) {
        case "link": {
          const steps =
            `To link your GitHub account:\n1. Open ${this.cfg.publicUrl}/github/login and sign in with GitHub (this only proves who you are; no access to your account is given).\n2. Copy the code shown.\n3. Send \`${this.cfg.prefix}verify YOURCODE\` here in this direct message.`;
          if (direct) return await reply(steps);
          try {
            const dm = await this.fluxer.openDm(m.author.id);
            await this.fluxer.sendMessage(dm, steps);
            return await reply(`<@${m.author.id}> I sent you a direct message with the steps.`);
          } catch (e) {
            // Direct messages closed: the steps hold no secret, so give them here instead.
            log.warn("direct message failed", { error: e });
            return await reply(
              `<@${m.author.id}> I could not send you a direct message (allow direct messages from this community's members to get them there). ${steps.replace("here in this direct message", "here; I delete that message right away")}`,
            );
          }
        }
        case "verify": {
          const code = args[0] ?? "";
          // Remove the message first: the code is single use, but keep it off the screen anyway.
          // A bot cannot delete a member's direct message, and nobody else sees it.
          if (!direct) await this.fluxer.deleteMessage(m.channel_id, m.id).catch(() => undefined);
          if (!CODE_RE.test(code)) {
            return void (await this.fluxer.sendMessage(m.channel_id, `<@${m.author.id}> That is not a valid code. Start with \`${this.cfg.prefix}link\`.`));
          }
          if (this.throttled(m.author.id)) {
            return void (await this.fluxer.sendMessage(m.channel_id, `<@${m.author.id}> Too many attempts. Try again in a few minutes.`));
          }
          const claim = this.store.consumeCode(code, this.now());
          if (!claim) {
            return void (await this.fluxer.sendMessage(m.channel_id, `<@${m.author.id}> That code is wrong or expired. Start again with \`${this.cfg.prefix}link\`.`));
          }
          const taken = this.store.getLinkByGithub(claim.githubId);
          if (taken && taken.fluxer_user_id !== m.author.id) {
            return void (await this.fluxer.sendMessage(m.channel_id, `<@${m.author.id}> That GitHub account is already linked to another member. Ask them to run \`${this.cfg.prefix}unlink\` first.`));
          }
          this.store.upsertLink(m.author.id, claim.githubId, claim.githubLogin, this.now());
          const out = await this.service.sync(m.author.id);
          return void (await this.fluxer.sendMessage(
            m.channel_id,
            `<@${m.author.id}> Linked to GitHub user \`${claim.githubLogin}\`. ${describe(out)}`,
          ));
        }
        case "unlink": {
          const removed = await this.service.unlink(m.author.id);
          return await reply(removed ? "Your GitHub link and the Contributor role are removed." : "You have no linked account.");
        }
        case "status": {
          const link = this.store.getLink(m.author.id);
          if (!link) return await reply(`You have not linked GitHub. Use \`${this.cfg.prefix}link\`.`);
          const when = link.last_checked ? new Date(link.last_checked).toISOString() : "never";
          return await reply(
            `Linked to \`${link.github_login}\`. Contributor: ${link.contributor ? "yes" : "no"}. Last checked: ${when}. Counted repos: ${this.cfg.repos.length}.`,
          );
        }
        case "recheck": {
          // Staff roles are only known in the community's channel, not in a direct message.
          if (direct || !this.isAdmin(m)) return await reply("Only staff can use this, in the link channel.");
          const target = (args[0] ?? "").replace(/[<@!>]/g, "");
          if (target) {
            const out = await this.service.sync(target, { refreshLogin: true });
            return await reply(`Recheck for <@${target}>: ${describe(out)}`);
          }
          await reply("Rechecking all linked members...");
          const s = await this.service.recheckAll();
          return await reply(`Done. Checked ${s.checked}, changed ${s.changed}, errors ${s.errors}, left the server ${s.removed}.`);
        }
        case "help":
          return await reply(
            `Commands: \`${this.cfg.prefix}link\`, \`${this.cfg.prefix}verify CODE\`, \`${this.cfg.prefix}unlink\`, \`${this.cfg.prefix}status\`. Staff: \`${this.cfg.prefix}recheck [@user]\`.`,
          );
      }
    } catch (e) {
      log.error("command failed", { cmd, error: e });
      await reply("Something went wrong. Try again later.");
    }
  }
}

export function describe(o: SyncOutcome): string {
  switch (o.status) {
    case "granted": return "You are a contributor, the Contributor role is granted.";
    case "kept": return "You are a contributor, the role stays.";
    case "revoked": return "No contribution found any more, the role is removed.";
    case "none": return "No accepted pull request of yours found in our repositories yet (approved in a review, or merged), so no role yet. Linked members are rechecked automatically.";
    case "error": return "I could not check right now. Your role is unchanged; it will be checked again later.";
    case "not_member": return "That user is not in this server.";
    case "not_linked": return "That user has not linked GitHub.";
  }
}
