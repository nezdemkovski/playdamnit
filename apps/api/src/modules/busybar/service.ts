import { createHash } from "node:crypto";

import { ForbiddenError, NotFoundError, ServiceUnavailableError } from "@/utils/errors";
import { createLogger } from "@/utils/enhancedLogger";
import { LogNamespace } from "@/utils/enums";
import { decodeJpeg, resize, toXpm } from "@/modules/busybar/xpm";

const logger = createLogger(LogNamespace.Busybar);

// A Steam proxy for the BUSY Bar app "Steam Now". The bar has a 128 KiB heap and reads HTTPS slowly, so the
// heavy Steam calls (a library is tens of KiB of JSON) run here and the bar gets a few numbers and its avatar
// as XPM. The caller's own Steam Web API key is used: nothing here touches members, the catalog or the
// server's Steam key. The key is never logged, cached or put in an error message.

const STEAM_API = "https://api.steampowered.com";
const STEAM_TIMEOUT_MS = 15_000;
/** A profile is asked of Steam at most this often per key and SteamID */
const CACHE_TTL_MS = 60 * 60_000;
/** A profile whose avatar failed is kept only briefly, so the next request tries the avatar again */
const CACHE_TTL_NO_AVATAR_MS = 5 * 60_000;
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

const cache = new Map<string, { until: number; profile: BusybarSteamProfile }>();
/** Profiles being asked of Steam now: a second request for the same one (a proxy's retry) waits for the first */
const inFlight = new Map<string, Promise<BusybarSteamProfile>>();
/**
 * Avatars by URL. Steam names avatar files by their content hash, so a URL always means the same picture: a
 * profile whose avatar download fails keeps the one read before, and an unchanged avatar is not read again.
 */
const avatars = new Map<string, NonNullable<BusybarSteamProfile["avatar"]>>();

/** Drops the oldest entry once a map is full; the maps only guard memory, not correctness */
const remember = <K, V>(map: Map<K, V>, key: K, value: V) => {
  map.delete(key);
  if (map.size >= CACHE_MAX) map.delete(map.keys().next().value!);
  map.set(key, value);
};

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
  // Steam answers 400 for a SteamID that is not a profile
  if (response.status === 400) throw new NotFoundError("No such Steam profile");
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

/**
 * The avatar as XPM: from the avatar cache when this URL was read before, otherwise downloaded. Null with a
 * logged reason when it could not be read; the profile is still served.
 */
const avatarOf = async (url: string | undefined): Promise<BusybarSteamProfile["avatar"]> => {
  if (!url) return null;
  const known = avatars.get(url);
  if (known) return known;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(STEAM_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const image = decodeJpeg(new Uint8Array(await response.arrayBuffer()));
    if (!image) throw new Error("not a baseline JPEG");
    const avatar = {
      small: toXpm(resize(image, AVATAR_SMALL)),
      large: toXpm(image.width === AVATAR_LARGE ? image : resize(image, AVATAR_LARGE)),
    };
    remember(avatars, url, avatar);
    return avatar;
  } catch (error) {
    // The avatar URL is public and carries no key
    logger.warn(
      `Steam avatar unavailable: ${error instanceof Error ? error.message : String(error)}`,
      { url },
    );
    return null;
  }
};

export abstract class BusybarService {
  /** The profile numbers and avatar of one Steam account, asked with the caller's key */
  static steamProfile(apiKey: string, steamId: string): Promise<BusybarSteamProfile> {
    const key = cacheKey(apiKey, steamId);
    const cached = cache.get(key);
    if (cached && Date.now() < cached.until) return Promise.resolve(cached.profile);

    const running = inFlight.get(key);
    if (running) return running;
    const request = askSteam(apiKey, steamId)
      .then(({ profile, avatarFailed }) => {
        remember(cache, key, {
          until: Date.now() + (avatarFailed ? CACHE_TTL_NO_AVATAR_MS : CACHE_TTL_MS),
          profile,
        });
        return profile;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, request);
    return request;
  }
}

/** One profile, straight from Steam */
const askSteam = async (
  apiKey: string,
  steamId: string,
): Promise<{ profile: BusybarSteamProfile; avatarFailed: boolean }> => {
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
  const recentGames = recent.response.games ?? [];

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
    // No games in two weeks answers with only total_count: 0; a private profile answers with nothing
    recent:
      recent.response.total_count === undefined
        ? null
        : {
            minutes: recentGames.reduce((sum, g) => sum + (g.playtime_2weeks ?? 0), 0),
            games: recent.response.total_count,
          },
    avatar: await avatarOf(player.avatar),
    updatedAt: Math.floor(Date.now() / 1000),
  };

  return { profile, avatarFailed: Boolean(player.avatar) && !profile.avatar };
};
