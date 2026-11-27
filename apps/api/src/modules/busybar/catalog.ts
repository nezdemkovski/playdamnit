import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { externalGame, game } from "@playdamnit/db/schema";

import { db } from "@/db/postgres";
import type { CatalogFacts, FactsLookup } from "@/modules/busybar/sales";
import { ExternalGameSourceId } from "@/utils/enums";

// What the catalog (IGDB) knows about Steam apps, for the BUSY Bar's game cards. Kept apart from the sales code,
// which takes it as an argument: the database module connects on import, the sales code is tested without one.

/**
 * The catalog's facts for Steam apps, by app id. An app found through IGDB's Steam links; when one app links to
 * several catalog entries (editions, ports) the base game with the most ratings wins, as for library imports.
 * Apps the catalog does not know are left out.
 */
export const catalogFacts: FactsLookup = async (appIds) => {
  if (!appIds.length) return new Map();
  const links = await db
    .selectDistinctOn([externalGame.uid], { uid: externalGame.uid, gameId: game.id })
    .from(externalGame)
    .innerJoin(game, eq(game.id, externalGame.gameId))
    .where(
      and(
        eq(externalGame.sourceId, ExternalGameSourceId.Steam),
        inArray(
          externalGame.uid,
          appIds.map((id) => String(id)),
        ),
        isNull(game.deletedAt),
      ),
    )
    .orderBy(
      externalGame.uid,
      sql`${game.versionParentId} is null desc`,
      sql`${game.totalRatingCount} desc nulls last`,
      game.id,
    );
  if (!links.length) return new Map();

  const games = await db.query.game.findMany({
    where: { id: { in: links.map((l) => l.gameId) } },
    columns: { id: true, summary: true, firstReleaseDate: true },
    with: {
      genres: true,
      gameModes: true,
      companyRoles: { with: { company: true } },
      timeToBeat: true,
    },
  });
  const byId = new Map(games.map((g) => [g.id, g]));

  const facts = new Map<number, CatalogFacts>();
  for (const link of links) {
    const g = byId.get(link.gameId);
    if (!g || !link.uid) continue;
    facts.set(Number(link.uid), {
      developer: g.companyRoles.find((r) => r.developer)?.company?.name ?? null,
      year: g.firstReleaseDate ? new Date(g.firstReleaseDate * 1000).getUTCFullYear() : null,
      genres: g.genres.map((genre) => genre.name),
      modes: g.gameModes.map((mode) => mode.name),
      summary: g.summary ?? null,
      timeToBeat: g.timeToBeat
        ? { normally: g.timeToBeat.normally ?? null, completely: g.timeToBeat.completely ?? null }
        : null,
    });
  }
  return facts;
};
