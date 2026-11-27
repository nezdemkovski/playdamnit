import { createHash } from "node:crypto";

import { ForbiddenError, NotFoundError, ServiceUnavailableError } from "@/utils/errors";
import { decodeJpeg, resize, toXpm } from "@/modules/busybar/xpm";

// A Steam proxy for the BUSY Bar app "Steam Now". The bar has a 128 KiB heap and reads HTTPS slowly, so the
// heavy Steam calls (a library is tens of KiB of JSON) run here and the bar gets a few numbers and its avatar
// as XPM. The caller's own Steam Web API key is used: nothing here touches members, the catalog or the
// server's Steam key. The key is never logged, cached or put in an error message.

const STEAM_API = "https://api.steampowered.com";
const STEAM_TIMEOUT_MS = 15_000;
/** A profile is asked of Steam at most this often per key and SteamID */
const CACHE_TTL_MS = 60 * 60_000;
const CACHE_MAX = 500;

export const AVATAR_SMALL = 16;
export const AVATAR_LARGE = 32;

export interface BusybarSteamProfile {
  name: string;
  /** Account creation, Unix seconds; null when the profile hides it */
  created: number | null;
  level: { level: number; xp: number; xpLevelStart: number; xpToNext: number } | null;
  /** Null when the game details are private */
  library: {
    games: number;
    /** All time, every game */
    minutes: number;
    unplayed: number;
    top: { appId: number; name: string; minutes: number } | null;
  } | null;
  /** The last two weeks */
  recent: { minutes: number; games: number } | null;
  /** XPM2, 16×16 and 32×32, at most 32 colours */
  avatar: { small: string; large: string } | null;
  /** When Steam was asked, Unix seconds */
  updatedAt: number;
}

interface PlayerSummary {
  personaname?: string;
  timecreated?: number;
  avatar?: string;
}

export interface OwnedGame {
  appid: number;
  name?: string;
  playtime_forever?: number;
}

interface RecentGame {
  playtime_2weeks?: number;
}

interface Badges {
  player_level?: number;
  player_xp?: number;
  player_xp_needed_current_level?: number;
  player_xp_needed_to_level_up?: number;
}

const cache = new Map<string, { at: number; profile: BusybarSteamProfile }>();

/** Only a hash of the key is kept, as part of the cache key */
const cacheKey = (apiKey: string, steamId: string) =>
  createHash("sha256").update(`${apiKey}:${steamId}`).digest("hex");

const steamGet = async <T>(
  apiKey: string,
  path: string,
  params: Record<string, string>,
): Promise<T> => {
  const url = new URL(path, STEAM_API);
  url.search = new URLSearchParams({ key: apiKey, format: "json", ...params }).toString();
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(STEAM_TIMEOUT_MS) });
  } catch {
    // The fetch error would carry the URL, and with it the key
    throw new ServiceUnavailableError("Steam did not answer");
  }
  if (response.status === 401 || response.status === 403) {
    throw new ForbiddenError("Steam rejected the API key");
  }
  if (!response.ok) throw new ServiceUnavailableError(`Steam answered ${response.status}`);
  return (await response.json()) as T;
};

/** Library totals; the most played game wins ties by the lower app id */
export const summarizeLibrary = (
  games: OwnedGame[],
): NonNullable<BusybarSteamProfile["library"]> => {
  let minutes = 0;
  let unplayed = 0;
  let top: OwnedGame | null = null;
  for (const game of games) {
    const played = game.playtime_forever ?? 0;
    minutes += played;
    if (played === 0) unplayed++;
    if (played > 0 && (!top || played > (top.playtime_forever ?? 0))) top = game;
  }
  return {
    games: games.length,
    minutes,
    unplayed,
    top: top
      ? {
          appId: top.appid,
          name: top.name ?? `App ${top.appid}`,
          minutes: top.playtime_forever ?? 0,
        }
      : null,
  };
};

const avatarOf = async (url: string | undefined): Promise<BusybarSteamProfile["avatar"]> => {
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(STEAM_TIMEOUT_MS) });
    if (!response.ok) return null;
    const image = decodeJpeg(new Uint8Array(await response.arrayBuffer()));
    if (!image) return null;
    return {
      small: toXpm(resize(image, AVATAR_SMALL)),
      large: toXpm(image.width === AVATAR_LARGE ? image : resize(image, AVATAR_LARGE)),
    };
  } catch {
    return null;
  }
};

export abstract class BusybarService {
  /** The profile numbers and avatar of one Steam account, asked with the caller's key */
  static async steamProfile(apiKey: string, steamId: string): Promise<BusybarSteamProfile> {
    const key = cacheKey(apiKey, steamId);
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.profile;

    const [summary, owned, recent, badges] = await Promise.all([
      steamGet<{ response: { players: PlayerSummary[] } }>(
        apiKey,
        "/ISteamUser/GetPlayerSummaries/v2/",
        {
          steamids: steamId,
        },
      ),
      steamGet<{ response: { games?: OwnedGame[] } }>(apiKey, "/IPlayerService/GetOwnedGames/v1/", {
        steamid: steamId,
        include_appinfo: "1",
        include_played_free_games: "1",
      }),
      steamGet<{ response: { total_count?: number; games?: RecentGame[] } }>(
        apiKey,
        "/IPlayerService/GetRecentlyPlayedGames/v1/",
        { steamid: steamId },
      ),
      steamGet<{ response: Badges }>(apiKey, "/IPlayerService/GetBadges/v1/", { steamid: steamId }),
    ]);

    const player = summary.response.players[0];
    if (!player) throw new NotFoundError("No such Steam profile");
    const level = badges.response;
    const recentGames = recent.response.games;

    const profile: BusybarSteamProfile = {
      name: player.personaname ?? "",
      created: player.timecreated ?? null,
      level:
        level.player_level === undefined
          ? null
          : {
              level: level.player_level,
              xp: level.player_xp ?? 0,
              xpLevelStart: level.player_xp_needed_current_level ?? 0,
              xpToNext: level.player_xp_needed_to_level_up ?? 0,
            },
      // A private profile (or private game details) answers with an empty object
      library: owned.response.games ? summarizeLibrary(owned.response.games) : null,
      recent: recentGames
        ? {
            minutes: recentGames.reduce((sum, g) => sum + (g.playtime_2weeks ?? 0), 0),
            games: recent.response.total_count ?? recentGames.length,
          }
        : null,
      avatar: await avatarOf(player.avatar),
      updatedAt: Math.floor(Date.now() / 1000),
    };

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, { at: Date.now(), profile });
    return profile;
  }
}
