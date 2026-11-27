import { afterEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";

import { BusybarService, BusybarSteamLive, summarizeLibrary } from "@/modules/busybar/service";
import { decodeJpeg, MAX_XPM_COLORS, resize, toXpm } from "@/modules/busybar/xpm";
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from "@/utils/errors";

// 32×32 baseline JPEG in four solid quadrants: red, green / blue, white
const AVATAR = new Uint8Array(
  readFileSync(new URL("./fixtures/busybar-avatar.jpg", import.meta.url)),
);

const pixel = (img: { width: number; rgb: Uint8Array }, x: number, y: number) => {
  const i = (y * img.width + x) * 3;
  return [img.rgb[i], img.rgb[i + 1], img.rgb[i + 2]];
};
const near = (actual: number[], expected: number[], tolerance = 24) =>
  actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance);

describe("busybar avatar", () => {
  test("decodes a baseline JPEG", () => {
    const img = decodeJpeg(AVATAR)!;
    expect(img.width).toBe(32);
    expect(img.height).toBe(32);
    expect(near(pixel(img, 4, 4), [220, 40, 40])).toBe(true);
    expect(near(pixel(img, 27, 4), [40, 200, 60])).toBe(true);
    expect(near(pixel(img, 4, 27), [40, 70, 220])).toBe(true);
    expect(near(pixel(img, 27, 27), [240, 240, 240])).toBe(true);
  });

  test("refuses what is not a JPEG", () => {
    expect(decodeJpeg(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(decodeJpeg(AVATAR.subarray(0, 200))).toBeNull();
  });

  test("scales down by averaging", () => {
    const small = resize(decodeJpeg(AVATAR)!, 16);
    expect(small.width).toBe(16);
    expect(near(pixel(small, 2, 2), [220, 40, 40])).toBe(true);
  });

  test("writes XPM2 the bar accepts", () => {
    const xpm = toXpm(resize(decodeJpeg(AVATAR)!, 16));
    const lines = xpm.split("\n");
    expect(lines[0]).toBe("! XPM2");
    const [width, height, colors, cpp] = lines[1].split(" ").map(Number);
    expect([width, height, cpp]).toEqual([16, 16, 1]);
    expect(colors).toBeLessThanOrEqual(MAX_XPM_COLORS);
    expect(lines).toHaveLength(2 + colors + height);
    expect(lines.slice(2 + colors).every((row) => row.length === width)).toBe(true);
  });
});

describe("summarizeLibrary", () => {
  test("totals, unplayed and the most played game", () => {
    expect(
      summarizeLibrary([
        { appid: 1, name: "One", playtime_forever: 30 },
        { appid: 2, name: "Two", playtime_forever: 0 },
        { appid: 3, name: "Three", playtime_forever: 90 },
        { appid: 4, playtime_forever: 90 },
      ]),
    ).toEqual({
      games: 4,
      minutes: 210,
      unplayed: 1,
      top: { appId: 3, name: "Three", minutes: 90 },
    });
  });

  test("no top game when nothing was played", () => {
    expect(summarizeLibrary([{ appid: 1, playtime_forever: 0 }]).top).toBeNull();
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake Steam; `avatar` names the profile's avatar file, so tests do not share the avatar cache */
const steam = (overrides: Record<string, () => Response> = {}, avatar = "a.jpg") =>
  mock(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    for (const [path, answer] of Object.entries(overrides))
      if (url.pathname.includes(path)) return answer();
    if (url.hostname.startsWith("avatars")) return new Response(AVATAR);
    if (url.pathname.includes("GetPlayerSummaries")) {
      return json({
        response: {
          players: [
            {
              personaname: "tester",
              timecreated: 1666983831,
              avatar: `https://avatars.example/${avatar}`,
            },
          ],
        },
      });
    }
    if (url.pathname.includes("GetOwnedGames")) {
      return json({ response: { games: [{ appid: 10, name: "Ten", playtime_forever: 120 }] } });
    }
    if (url.pathname.includes("GetRecentlyPlayedGames")) {
      return json({ response: { total_count: 1, games: [{ playtime_2weeks: 45 }] } });
    }
    if (url.pathname.includes("GetBadges")) {
      return json({
        response: {
          player_level: 12,
          player_xp: 1487,
          player_xp_needed_current_level: 1400,
          player_xp_needed_to_level_up: 113,
        },
      });
    }
    return json({}, 404);
  });

describe("BusybarService.steamProfile", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const KEY = "0123456789ABCDEF0123456789ABCDEF";
  test("answers with numbers and both avatars, then from the cache", async () => {
    const fetchMock = steam();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const profile = await BusybarService.steamProfile(KEY, "76561190000000001");
    expect(profile.name).toBe("tester");
    expect(profile.level).toEqual({ level: 12, xp: 1487, xpLevelStart: 1400, xpToNext: 113 });
    expect(profile.library).toEqual({
      games: 1,
      minutes: 120,
      unplayed: 0,
      top: { appId: 10, name: "Ten", minutes: 120 },
    });
    expect(profile.recent).toEqual({ minutes: 45, games: 1 });
    expect(profile.avatar?.small.startsWith("! XPM2\n16 16 ")).toBe(true);
    expect(profile.avatar?.large.startsWith("! XPM2\n32 32 ")).toBe(true);

    const calls = fetchMock.mock.calls.length;
    await BusybarService.steamProfile(KEY, "76561190000000001");
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  test("a failed avatar is asked again after minutes, not an hour", async () => {
    const start = new Date("2026-01-01T00:00:00Z");
    setSystemTime(start);
    try {
      let avatarDown = true;
      const fetchMock = steam(
        {
          "down.jpg": () =>
            avatarDown ? new Response("down", { status: 503 }) : new Response(AVATAR),
        },
        "down.jpg",
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const id = "76561190000000006";
      expect((await BusybarService.steamProfile(KEY, id)).avatar).toBeNull();

      avatarDown = false;
      setSystemTime(new Date(start.getTime() + 60_000));
      expect((await BusybarService.steamProfile(KEY, id)).avatar).toBeNull(); // still cached

      setSystemTime(new Date(start.getTime() + 6 * 60_000));
      expect((await BusybarService.steamProfile(KEY, id)).avatar).not.toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test("two requests at once ask Steam once", async () => {
    const fetchMock = steam({}, "same.jpg");
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const id = "76561190000000007";
    const [a, b] = await Promise.all([
      BusybarService.steamProfile(KEY, id),
      BusybarService.steamProfile(KEY, id),
    ]);
    expect(a).toBe(b);
    // four Steam calls and one avatar
    expect(fetchMock.mock.calls.length).toBe(5);
  });

  test("a failed request is not kept: the next one asks again", async () => {
    let down = true;
    globalThis.fetch = steam({
      GetBadges: () => (down ? new Response("busy", { status: 502 }) : json({ response: {} })),
    }) as unknown as typeof fetch;
    const id = "76561190000000008";
    expect(await BusybarService.steamProfile(KEY, id).catch((e: unknown) => e)).toBeInstanceOf(
      ServiceUnavailableError,
    );
    down = false;
    expect((await BusybarService.steamProfile(KEY, id)).name).toBe("tester");
  });

  test("an avatar read before survives a failed download", async () => {
    const start = new Date("2026-01-01T00:00:00Z");
    setSystemTime(start);
    try {
      let avatarDown = false;
      globalThis.fetch = steam(
        {
          "known.jpg": () =>
            avatarDown ? new Response("down", { status: 503 }) : new Response(AVATAR),
        },
        "known.jpg",
      ) as unknown as typeof fetch;
      expect((await BusybarService.steamProfile(KEY, "76561190000000009")).avatar).not.toBeNull();
      avatarDown = true;
      // another profile with the same picture, or the same one after its cache expired
      expect((await BusybarService.steamProfile(KEY, "76561190000000010")).avatar).not.toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test("no games in two weeks is zero, not unknown", async () => {
    globalThis.fetch = steam({
      GetRecentlyPlayedGames: () => json({ response: { total_count: 0 } }),
    }) as unknown as typeof fetch;
    expect((await BusybarService.steamProfile(KEY, "76561190000000011")).recent).toEqual({
      minutes: 0,
      games: 0,
    });
  });

  test("Steam's 400 for a non-profile SteamID is a 404", async () => {
    globalThis.fetch = steam({
      GetOwnedGames: () => new Response("Bad Request", { status: 400 }),
    }) as unknown as typeof fetch;
    expect(
      await BusybarService.steamProfile(KEY, "76561190000000012").catch((e: unknown) => e),
    ).toBeInstanceOf(NotFoundError);
  });

  test("a private library is null, not an error", async () => {
    globalThis.fetch = steam({
      GetOwnedGames: () => json({ response: {} }),
    }) as unknown as typeof fetch;
    const profile = await BusybarService.steamProfile(KEY, "76561190000000002");
    expect(profile.library).toBeNull();
  });

  test("a rejected key is a 403 that does not carry the key", async () => {
    globalThis.fetch = steam({
      GetPlayerSummaries: () => new Response("Forbidden", { status: 403 }),
    }) as unknown as typeof fetch;
    const error = await BusybarService.steamProfile(KEY, "76561190000000003").catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(String((error as Error).message)).not.toContain(KEY);
  });

  test("a failed request does not leak the key through the fetch error", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      throw new TypeError(`Unable to connect: ${String(input)}`);
    }) as unknown as typeof fetch;
    const error = await BusybarService.steamProfile(KEY, "76561190000000004").catch(
      (e: unknown) => e,
    );
    expect(String((error as Error).message)).not.toContain(KEY);
  });

  test("an unknown SteamID is a 404", async () => {
    globalThis.fetch = steam({
      GetPlayerSummaries: () => json({ response: { players: [] } }),
    }) as unknown as typeof fetch;
    expect(
      await BusybarService.steamProfile(KEY, "76561190000000005").catch((e: unknown) => e),
    ).toBeInstanceOf(NotFoundError);
  });
});

const live = (overrides: Record<string, () => Response> = {}) =>
  mock(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    for (const [path, answer] of Object.entries(overrides))
      if (url.pathname.includes(path)) return answer();
    if (url.hostname.startsWith("avatars") || url.hostname.startsWith("media"))
      return new Response(AVATAR);
    if (url.pathname.includes("GetFriendList")) {
      return json({
        friendslist: {
          friends: ["1", "2", "3", "4"].map((n) => ({ steamid: `7656119000000000${n}` })),
        },
      });
    }
    if (url.pathname.includes("GetPlayerSummaries")) {
      return json({
        response: {
          players: [
            {
              steamid: "76561190000000001",
              personaname: "zed",
              personastate: 1,
              avatar: "https://avatars.example/f1.jpg",
            },
            {
              steamid: "76561190000000002",
              personaname: "amy",
              personastate: 1,
              gameid: "570",
              gameextrainfo: "Dota 2",
              avatar: "https://avatars.example/f2.jpg",
            },
            {
              steamid: "76561190000000003",
              personaname: "bob",
              personastate: 0,
              avatar: "https://avatars.example/f3.jpg",
            },
            {
              steamid: "76561190000000004",
              personaname: "cat",
              personastate: 3,
              avatar: "https://avatars.example/f4.jpg",
            },
          ],
        },
      });
    }
    if (url.pathname.includes("GetOwnedGames")) {
      return json({
        response: {
          games: [
            {
              appid: 1086940,
              name: "Baldur's Gate 3",
              playtime_forever: 10994,
              img_icon_url: "abc",
            },
          ],
        },
      });
    }
    if (url.pathname.includes("GetPlayerAchievements")) {
      return json({
        playerstats: {
          gameName: "Baldur's Gate 3",
          achievements: [
            { achieved: 1, unlocktime: 100, name: "First" },
            { achieved: 1, unlocktime: 300, name: "Latest" },
            { achieved: 0, unlocktime: 0, name: "Not yet" },
          ],
        },
      });
    }
    return json({}, 404);
  });

describe("BusybarSteamLive", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const KEY = "0123456789ABCDEF0123456789ABCDEF";

  test("friends: in a game first, offline left out, each with an avatar", async () => {
    globalThis.fetch = live() as unknown as typeof fetch;
    const answer = await BusybarSteamLive.friends(KEY, "76561190000000100");
    expect(answer.friends.map((f) => [f.name, f.presence, f.game])).toEqual([
      ["amy", "play", "Dota 2"],
      ["zed", "online", null],
      ["cat", "away", null],
    ]);
    expect(answer).toMatchObject({ online: 3, inGame: 1, private: false });
    expect(answer.friends.every((f) => f.avatar?.startsWith("! XPM2\n16 16 "))).toBe(true);
  });

  test("a private friends list is empty, not an error", async () => {
    globalThis.fetch = live({
      GetFriendList: () => new Response("Unauthorized", { status: 401 }),
    }) as unknown as typeof fetch;
    expect(await BusybarSteamLive.friends(KEY, "76561190000000101")).toMatchObject({
      friends: [],
      private: true,
    });
  });

  test("a rejected key on summaries is still a 403", async () => {
    globalThis.fetch = live({
      GetPlayerSummaries: () => new Response("Forbidden", { status: 403 }),
    }) as unknown as typeof fetch;
    expect(
      await BusybarSteamLive.friends(KEY, "76561190000000102").catch((e: unknown) => e),
    ).toBeInstanceOf(ForbiddenError);
  });

  test("game: icon, playtime and the latest achievement by name", async () => {
    globalThis.fetch = live() as unknown as typeof fetch;
    const game = await BusybarSteamLive.game(KEY, "76561190000000103", 1086940);
    expect(game).toMatchObject({ appId: 1086940, name: "Baldur's Gate 3", minutes: 10994 });
    expect(game.icon?.startsWith("! XPM2\n16 16 ")).toBe(true);
    expect(game.achievements).toEqual({ done: 2, total: 3, last: { name: "Latest", at: 300 } });
  });

  test("a game without achievements or outside the library still answers", async () => {
    globalThis.fetch = live({
      GetOwnedGames: () => json({ response: {} }),
      GetPlayerAchievements: () => new Response("Requested app has no stats", { status: 400 }),
    }) as unknown as typeof fetch;
    expect(await BusybarSteamLive.game(KEY, "76561190000000104", 570)).toMatchObject({
      appId: 570,
      name: null,
      minutes: null,
      icon: null,
      achievements: null,
    });
  });
});
