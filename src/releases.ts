// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import type { Store } from "./db.ts";
import type { FluxerApi } from "./fluxer.ts";
import type { Release } from "./github.ts";
import { log } from "./log.ts";

export interface ReleaseSource {
  listReleases(repo: string): Promise<Release[]>;
}

export function formatRelease(r: Release): string {
  const notes = r.body.trim().replace(/\r/g, "").slice(0, 900);
  return `**${r.repo.split("/")[1]} ${r.name}**${r.prerelease ? " (pre-release)" : ""}\n${notes ? notes + "\n" : ""}${r.url}`;
}

/**
 * Posts releases newer than the last one seen per repo. The first run for a repo only records
 * the newest release so that old releases are not flooded into the channel.
 */
export async function pollReleases(
  repos: string[],
  channelId: string,
  store: Store,
  src: ReleaseSource,
  fluxer: FluxerApi,
): Promise<number> {
  let posted = 0;
  for (const repo of repos) {
    try {
      const rels = (await src.listReleases(repo)).filter((r) => !r.draft).sort((a, b) => a.id - b.id);
      if (rels.length === 0) continue;
      const last = store.getLastRelease(repo);
      if (last === undefined) {
        store.setLastRelease(repo, rels[rels.length - 1]!.id);
        continue;
      }
      for (const r of rels.filter((x) => x.id > last)) {
        await fluxer.sendMessage(channelId, formatRelease(r));
        store.setLastRelease(repo, r.id);
        posted++;
      }
    } catch (e) {
      log.warn("release poll failed", { repo, error: e });
    }
  }
  return posted;
}
