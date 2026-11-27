import { createHash } from "node:crypto";

import { ForbiddenError, NotFoundError, ServiceUnavailableError } from "@/utils/errors";
import { createLogger } from "@/utils/enhancedLogger";
import { LogNamespace } from "@/utils/enums";
import { barPicture, decodeJpeg, FACE, ICON, PICTURE } from "@/modules/busybar/xpm";

const logger = createLogger(LogNamespace.Busybar);

// A Steam proxy for the BUSY Bar app "Steam Now". The bar has a 128 KiB heap and reads HTTPS slowly, so the
// Steam calls and the pictures are done here and the bar gets only what it draws: pictures as XPM, a few words
// and numbers. The caller's own Steam Web API key is used: nothing here touches members, the catalog or the
// server's Steam key. The key is never logged, cached or put in an error message.

const STEAM_API = "https://api.steampowered.com";
const STEAM_TIMEOUT_MS = 15_000;
/** An avatar is asked of Steam at most this often per key and SteamID */
const PROFILE_TTL_MS = 60 * 60_000;
/** Without an avatar (it failed to download) the profile is kept only briefly, so the next request tries again */
const PROFILE_TTL_NO_AVATAR_MS = 5 * 60_000;
const CACHE_MAX = 500;

export interface BusybarSteamProfile {
  /**
   * XPM2 14×14, the bar's picture beside two lines of text: cut to the middle, scaled down once from Steam's
   * full-size avatar, contrast and colour given back, 16 colours. Null when Steam's avatar could not be read.
   */
  avatar: string | null;
}

interface PlayerSummary {
  avatar?: string;
  /** 184×184 */
  avatarfull?: string;
}

/**
 * Avatars by URL. Steam names avatar files by their content hash, so a URL always means the same picture: a
 * profile whose avatar download fails keeps the one read before, and an unchanged avatar is not read again.
 */
const avatars = new Map<string, Avatar>();

/** One avatar in every size the bar draws it */
interface Avatar {
  /** 14×14, beside the text */
  picture: string;
  /** 7×7, a friend's face in a row of them */
  face: string;
}

/** Drops the oldest entry once a map is full; the maps only guard memory, not correctness */
export const remember = <K, V>(map: Map<K, V>, key: K, value: V) => {
  map.delete(key);
  if (map.size >= CACHE_MAX) map.delete(map.keys().next().value!);
  map.set(key, value);
};

/** Only a hash of the key is kept, as part of the cache key */
export const cacheKey = (apiKey: string, steamId: string) =>
  createHash("sha256").update(`${apiKey}:${steamId}`).digest("hex");

/** Steam's answer when a profile keeps that part private (a friends list, game details) */
export class SteamPrivateError extends Error {}

export const steamGet = async <T>(
  apiKey: string,
  path: string,
  params: Record<string, string>,
  { privateIs401 = false } = {},
): Promise<T> => {
  const url = new URL(path, STEAM_API);
  url.search = new URLSearchParams({
    key: apiKey,
    format: "json",
    ...params,
  }).toString();
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(STEAM_TIMEOUT_MS),
    });
  } catch {
    // The fetch error would carry the URL, and with it the key
    throw new ServiceUnavailableError("Steam did not answer");
  }
  // GetFriendList answers 401 for a private friends list, with a valid key
  if (response.status === 401 && privateIs401) throw new SteamPrivateError();
  if (response.status === 401 || response.status === 403) {
    throw new ForbiddenError("Steam rejected the API key");
  }
  // Steam answers 400 for a SteamID that is not a profile
  if (response.status === 400) throw new NotFoundError("No such Steam profile");
  if (!response.ok) throw new ServiceUnavailableError(`Steam answered ${response.status}`);
  return (await response.json()) as T;
};

/**
 * The avatar as XPM: from the avatar cache when this URL was read before, otherwise downloaded. Null with a
 * logged reason when it could not be read; the profile is still served. Steam's full-size avatar (184×184) is the
 * source: each size is scaled down from it once, which keeps far more of the face than scaling the 32×32 again.
 */
const avatarOf = async (url: string | undefined): Promise<Avatar | null> => {
  if (!url) return null;
  const known = avatars.get(url);
  if (known) return known;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(STEAM_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const image = decodeJpeg(new Uint8Array(await response.arrayBuffer()));
    if (!image) throw new Error("not a baseline JPEG");
    const avatar = { picture: barPicture(image, PICTURE), face: barPicture(image, FACE) };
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

/** Answers from a cache, and one Steam request at a time per key: a retry waits for the request running */
export function memo<T>(ttl: (value: T) => number) {
  const values = new Map<string, { until: number; value: T }>();
  const running = new Map<string, Promise<T>>();
  return (key: string, ask: () => Promise<T>): Promise<T> => {
    const hit = values.get(key);
    if (hit && Date.now() < hit.until) return Promise.resolve(hit.value);
    const now = running.get(key);
    if (now) return now;
    const request = ask()
      .then((value) => {
        remember(values, key, { until: Date.now() + ttl(value), value });
        return value;
      })
      .finally(() => running.delete(key));
    running.set(key, request);
    return request;
  };
}

const profileMemo = memo<BusybarSteamProfile>((p) =>
  p.avatar ? PROFILE_TTL_MS : PROFILE_TTL_NO_AVATAR_MS,
);

/** One profile's avatar, straight from Steam */
const askProfile = async (apiKey: string, steamId: string): Promise<BusybarSteamProfile> => {
  const summary = await steamGet<{ response: { players: PlayerSummary[] } }>(
    apiKey,
    "/ISteamUser/GetPlayerSummaries/v2/",
    { steamids: steamId },
  );
  const player = summary.response.players[0];
  if (!player) throw new NotFoundError("No such Steam profile");
  return { avatar: (await avatarOf(player.avatarfull ?? player.avatar))?.picture ?? null };
};

export abstract class BusybarService {
  /** The avatar of one Steam account, asked with the caller's key */
  static steamProfile(apiKey: string, steamId: string): Promise<BusybarSteamProfile> {
    return profileMemo(cacheKey(apiKey, steamId), () => askProfile(apiKey, steamId));
  }
}

// ---------- friends and the current game ----------

/** Steam's personastate 0..6 as the bar shows it: snooze reads as away, looking to trade or play as online */
export type BusybarPresence = "play" | "online" | "busy" | "away" | "offline";
const PRESENCE: BusybarPresence[] = [
  "offline",
  "online",
  "busy",
  "away",
  "away",
  "online",
  "online",
];
const RANK: Record<BusybarPresence, number> = {
  play: 0,
  online: 1,
  busy: 2,
  away: 3,
  offline: 4,
};

/** How many friends the bar gets at most: it shows them one by one, and each carries an avatar */
export const FRIENDS_MAX = 12;
const FRIENDS_TTL_MS = 60_000;
const GAME_TTL_MS = 2 * 60_000;

export interface BusybarFriend {
  name: string;
  presence: BusybarPresence;
  /** The game's name while in one */
  game: string | null;
  gameId: number | null;
  /** XPM2 14×14, made like the profile's avatar */
  avatar: string | null;
  /** XPM2 7×7, cut closer to the face, for a row of faces */
  face: string | null;
}

export interface BusybarFriends {
  /** In a game first, then online, busy and away; offline friends are left out */
  friends: BusybarFriend[];
  online: number;
  inGame: number;
  /** The friends list is private: Steam tells nothing */
  private: boolean;
}

/** What is happening on one Steam account now: everything the bar's Now tab shows */
export interface BusybarNow {
  presence: BusybarPresence;
  /** The game running now */
  game: (BusybarGame & { name: string; since: number }) | null;
  /** The game played last, while none runs; null when Steam knows none (or keeps the library private) */
  last: { name: string; at: number } | null;
}

interface BusybarGame {
  appId: number;
  /** Steam's 32×32 icon as XPM2 14×14, with contrast and colour given back; null outside the library */
  icon: string | null;
  /** Null when the game has no achievements or keeps them private */
  achievements: {
    done: number;
    total: number;
    /** The name of the latest one unlocked */
    last: string | null;
  } | null;
}

interface FriendSummary {
  steamid: string;
  personaname?: string;
  personastate?: number;
  gameid?: string;
  gameextrainfo?: string;
  avatar?: string;
  avatarfull?: string;
}

const friendsMemo = memo<BusybarFriends>(() => FRIENDS_TTL_MS);
// a game whose icon failed is asked again sooner, like the profile's avatar
const gameMemo = memo<BusybarGame>((g) => (g.icon ? GAME_TTL_MS : 30_000));

/** Game icons by URL; Steam names them by content, so a URL is always the same picture */
const icons = new Map<string, string>();
export const iconOf = async (appId: number, hash: string | undefined): Promise<string | null> => {
  if (!hash) return null;
  const url = `https://media.steampowered.com/steamcommunity/public/images/apps/${appId}/${hash}.jpg`;
  const known = icons.get(url);
  if (known) return known;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(STEAM_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const image = decodeJpeg(new Uint8Array(await response.arrayBuffer()));
    if (!image) throw new Error("not a baseline JPEG");
    const icon = barPicture(image, ICON);
    remember(icons, url, icon);
    return icon;
  } catch (error) {
    logger.warn(
      `Steam game icon unavailable: ${error instanceof Error ? error.message : String(error)}`,
      { url },
    );
    return null;
  }
};

/** Friends sorted the way the bar lists them; offline friends left out */
export const sortFriends = (friends: FriendSummary[]): FriendSummary[] =>
  friends
    .filter((f) => (f.personastate ?? 0) > 0 || f.gameid)
    .map((f) => ({ f, p: presenceOf(f) }))
    .toSorted(
      (a, b) =>
        RANK[a.p] - RANK[b.p] || (a.f.personaname ?? "").localeCompare(b.f.personaname ?? ""),
    )
    .map(({ f }) => f);
const presenceOf = (f: { personastate?: number; gameid?: string }): BusybarPresence =>
  f.gameid ? "play" : (PRESENCE[f.personastate ?? 0] ?? "online");

const askFriends = async (apiKey: string, steamId: string): Promise<BusybarFriends> => {
  let ids: string[];
  try {
    const list = await steamGet<{
      friendslist?: { friends?: { steamid: string }[] };
    }>(
      apiKey,
      "/ISteamUser/GetFriendList/v1/",
      { steamid: steamId, relationship: "friend" },
      { privateIs401: true },
    );
    ids = (list.friendslist?.friends ?? []).map((f) => f.steamid);
  } catch (error) {
    if (error instanceof SteamPrivateError) {
      return { friends: [], online: 0, inGame: 0, private: true };
    }
    throw error;
  }
  // GetPlayerSummaries takes 100 SteamIDs at a time
  const chunks: string[][] = [];
  for (let k = 0; k < ids.length; k += 100) chunks.push(ids.slice(k, k + 100));
  const answers = await Promise.all(
    chunks.map((chunk) =>
      steamGet<{ response: { players: FriendSummary[] } }>(
        apiKey,
        "/ISteamUser/GetPlayerSummaries/v2/",
        {
          steamids: chunk.join(","),
        },
      ),
    ),
  );
  const awake = sortFriends(answers.flatMap((a) => a.response.players));
  const shown = awake.slice(0, FRIENDS_MAX);
  const friends = await Promise.all(
    shown.map(async (f) => {
      const avatar = await avatarOf(f.avatarfull ?? f.avatar);
      return {
        name: f.personaname ?? "",
        presence: presenceOf(f),
        game: f.gameid ? (f.gameextrainfo ?? null) : null,
        gameId: f.gameid ? Number(f.gameid) : null,
        avatar: avatar?.picture ?? null,
        face: avatar?.face ?? null,
      };
    }),
  );
  return {
    friends,
    online: awake.length,
    inGame: awake.filter((f) => f.gameid).length,
    private: false,
  };
};

interface PlayerAchievement {
  achieved?: number;
  unlocktime?: number;
  name?: string;
}

/** Unlocked and total, and the latest unlocked by its name */
export const summarizeAchievements = (list: PlayerAchievement[]): BusybarGame["achievements"] => {
  if (!list.length) return null;
  let done = 0;
  let last: { name: string; at: number } | null = null;
  for (const a of list) {
    if (!a.achieved) continue;
    done++;
    const at = a.unlocktime ?? 0;
    if (!last || at > last.at) last = { name: a.name ?? "", at };
  }
  return { done, total: list.length, last: last?.name ?? null };
};

const askGame = async (apiKey: string, steamId: string, appId: number): Promise<BusybarGame> => {
  const [owned, achievements] = await Promise.all([
    // the library is the only place Steam names a game's icon file
    steamGet<{
      response: { games?: { appid: number; img_icon_url?: string }[] };
    }>(apiKey, "/IPlayerService/GetOwnedGames/v1/", {
      steamid: steamId,
      include_appinfo: "1",
      include_played_free_games: "1",
      "appids_filter[0]": String(appId),
    }),
    // 400 for a game without achievements, 403 for private game details: no achievements to show
    steamGet<{
      playerstats?: { achievements?: PlayerAchievement[] };
    }>(apiKey, "/ISteamUserStats/GetPlayerAchievements/v1/", {
      steamid: steamId,
      appid: String(appId),
      l: "english",
    }).catch(() => null),
  ]);
  const game = owned.response.games?.[0];
  return {
    appId,
    icon: await iconOf(appId, game?.img_icon_url),
    achievements: summarizeAchievements(achievements?.playerstats?.achievements ?? []),
  };
};

/** How often Steam is asked about a player's status: a bar asks every minute, a retry hits the cache */
const STATUS_TTL_MS = 20_000;
/** The library (for the game played last) is large: asked at most this often, and only while no game runs */
const LAST_TTL_MS = 10 * 60_000;

interface PlayerStatus {
  personastate?: number;
  gameid?: string;
  gameextrainfo?: string;
}

const statusMemo = memo<PlayerStatus>(() => STATUS_TTL_MS);
const lastMemo = memo<BusybarNow["last"]>(() => LAST_TTL_MS);
/**
 * Games seen running, per key and SteamID: Steam tells which game runs but not since when, so a session starts
 * when it is first seen here. One that ended is the game played last until Steam's library says otherwise.
 */
const sessions = new Map<string, { appId: number; name: string; since: number }>();
const ended = new Map<string, { name: string; at: number }>();

const askStatus = async (apiKey: string, steamId: string): Promise<PlayerStatus> => {
  const summary = await steamGet<{ response: { players: PlayerStatus[] } }>(
    apiKey,
    "/ISteamUser/GetPlayerSummaries/v2/",
    { steamids: steamId },
  );
  const player = summary.response.players[0];
  if (!player) throw new NotFoundError("No such Steam profile");
  return player;
};

/** The game with the latest last-played time in the library; null for a private or empty library */
const askLast = async (apiKey: string, steamId: string): Promise<BusybarNow["last"]> => {
  const owned = await steamGet<{
    response: { games?: { appid: number; name?: string; rtime_last_played?: number }[] };
  }>(apiKey, "/IPlayerService/GetOwnedGames/v1/", {
    steamid: steamId,
    include_appinfo: "1",
    include_played_free_games: "1",
  });
  return latestPlayed(owned.response.games ?? []);
};

export const latestPlayed = (
  games: { appid: number; name?: string; rtime_last_played?: number }[],
): BusybarNow["last"] => {
  let last: BusybarNow["last"] = null;
  for (const g of games) {
    const at = g.rtime_last_played ?? 0;
    if (at > 0 && (!last || at > last.at)) last = { name: g.name ?? `App ${g.appid}`, at };
  }
  return last;
};

const askNow = async (apiKey: string, steamId: string): Promise<BusybarNow> => {
  const key = cacheKey(apiKey, steamId);
  const player = await statusMemo(key, () => askStatus(apiKey, steamId));
  const now = Math.floor(Date.now() / 1000);
  const appId = player.gameid ? Number(player.gameid) : null;

  if (appId) {
    let session = sessions.get(key);
    if (session?.appId !== appId) {
      session = { appId, name: player.gameextrainfo ?? `App ${appId}`, since: now };
      remember(sessions, key, session);
    }
    const game = await gameMemo(`${key}:${appId}`, () => askGame(apiKey, steamId, appId));
    return {
      presence: "play",
      game: { ...game, name: session.name, since: session.since },
      last: null,
    };
  }

  const session = sessions.get(key);
  if (session) {
    sessions.delete(key);
    remember(ended, key, { name: session.name, at: now });
  }
  const fromLibrary = await lastMemo(key, () => askLast(apiKey, steamId));
  const justEnded = ended.get(key) ?? null;
  return {
    presence: presenceOf(player),
    game: null,
    last: justEnded && (!fromLibrary || justEnded.at >= fromLibrary.at) ? justEnded : fromLibrary,
  };
};

export abstract class BusybarSteamLive {
  /** Friends who are not offline, with their game and avatar */
  static friends(apiKey: string, steamId: string): Promise<BusybarFriends> {
    return friendsMemo(cacheKey(apiKey, steamId), () => askFriends(apiKey, steamId));
  }

  /** Your status, the game running with its icon and achievements, or the game played last */
  static now(apiKey: string, steamId: string): Promise<BusybarNow> {
    return askNow(apiKey, steamId);
  }
}
