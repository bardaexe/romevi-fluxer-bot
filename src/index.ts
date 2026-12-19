// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { loadConfig } from "./config.ts";
import { Store } from "./db.ts";
import { Gateway, FluxerRest } from "./fluxer.ts";
import { GitHub } from "./github.ts";
import { ContributorService } from "./service.ts";
import { CommandHandler } from "./commands.ts";
import { createWeb } from "./web.ts";
import { pollReleases } from "./releases.ts";
import { log, setLogLevel } from "./log.ts";

const cfg = loadConfig();
setLogLevel(cfg.logLevel);

const store = new Store(cfg.databasePath);
const github = new GitHub(cfg.github, cfg.repos, cfg.minPullRequests);
const rest = new FluxerRest(cfg.apiBase, cfg.fluxerToken);
const service = new ContributorService(cfg.guildId, cfg.contributorRoleId, store, github, rest);

let gateway: Gateway;
const commands = new CommandHandler(cfg, store, service, rest, () => gateway?.selfId);

const web = createWeb(cfg.publicUrl, store, github, cfg.prefix);
web.listen(cfg.port, () => log.info("web listening", { port: cfg.port, publicUrl: cfg.publicUrl }));

const me = await rest.me();
log.info("authenticated with Fluxer", { bot: me.username });
const gwUrl = (await rest.gatewayUrl()) ?? cfg.gatewayUrl;
gateway = new Gateway(gwUrl, cfg.fluxerToken, {
  onMessage: (m) => void commands.handle(m).catch((e) => log.error("handler crashed", { error: e })),
});
gateway.start();

const every = (minutes: number, fn: () => Promise<unknown>, name: string) =>
  setInterval(() => void fn().catch((e) => log.error(`${name} failed`, { error: e })), minutes * 60_000);

every(cfg.recheckMinutes, () => service.recheckAll(), "recheck");
every(1, async () => store.purgeExpired(), "purge");
if (cfg.releaseChannelId) {
  const ch = cfg.releaseChannelId;
  const run = () => pollReleases(cfg.repos, ch, store, github, rest);
  void run().catch((e) => log.error("release poll failed", { error: e }));
  every(cfg.releasePollMinutes, run, "release poll");
}

const shutdown = () => {
  log.info("shutting down");
  gateway.stop();
  web.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
