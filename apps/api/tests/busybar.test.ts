import { afterEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";

import { BusybarService, BusybarSteamLive } from "@/modules/busybar/service";
import {
  barPicture,
  cropCentre,
  decodeJpeg,
  enhance,
  FACE,
  MAX_XPM_COLORS,
  PICTURE,
  resize,
  type RgbImage,
  toXpm,
} from "@/modules/busybar/xpm";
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

describe("bar pictures", () => {
  test("cuts the middle of a picture", () => {
    const img = decodeJpeg(AVATAR)!;
    const middle = cropCentre(img, 0.5);
    expect([middle.width, middle.height]).toEqual([16, 16]);
    // the four colour quarters meet in the middle: each corner of the cut keeps its quarter's colour
    expect(near(pixel(middle, 0, 0), [220, 40, 40])).toBe(true);
    expect(near(pixel(middle, 15, 15), [240, 240, 240])).toBe(true);
  });

  test("gives back contrast and colour lost in scaling down", () => {
    const flat: RgbImage = {
      width: 2,
      height: 1,
      rgb: new Uint8Array([140, 110, 110, 110, 110, 140]),
    };
    const out = enhance(flat, { contrast: 1.5, saturation: 1.5, sharpen: 0 });
    expect(out.rgb[0] - out.rgb[2]).toBeGreaterThan(30); // redder than before
    expect(out.rgb[5] - out.rgb[3]).toBeGreaterThan(30); // bluer than before
  });

  test("keeps to the palette size asked", () => {
    const xpm = barPicture(decodeJpeg(AVATAR)!, FACE);
    const [width, height, colors] = xpm.split("\n")[1].split(" ").map(Number);
    expect([width, height]).toEqual([7, 7]);
    expect(colors).toBeLessThanOrEqual(FACE.colors);
    expect(barPicture(decodeJpeg(AVATAR)!, PICTURE).split("\n")[1].startsWith("14 14 ")).toBe(true);
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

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
              avatar: `https://avatars.example/small-${avatar}`,
              avatarfull: `https://avatars.example/${avatar}`,
            },
          ],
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
  test("answers with the avatar alone, made from the full-size one, then from the cache", async () => {
    const fetchMock = steam();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const profile = await BusybarService.steamProfile(KEY, "76561190000000001");
    expect(Object.keys(profile)).toEqual(["avatar"]);
    expect(profile.avatar?.startsWith("! XPM2\n14 14 ")).toBe(true);
    const asked = fetchMock.mock.calls.map(([u]) => new URL(String(u)));
    expect(asked.some((u) => u.pathname === "/a.jpg")).toBe(true);
    expect(asked.some((u) => u.pathname.includes("small-"))).toBe(false);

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
    // one Steam call and one avatar
    expect(fetchMock.mock.calls.length).toBe(2);
  });

  test("a failed request is not kept: the next one asks again", async () => {
    let down = true;
    const ok = steam({}, "retry.jpg");
    globalThis.fetch = mock(async (input: string | URL | Request) =>
      down ? new Response("busy", { status: 502 }) : ok(input),
    ) as unknown as typeof fetch;
    const id = "76561190000000008";
    expect(await BusybarService.steamProfile(KEY, id).catch((e: unknown) => e)).toBeInstanceOf(
      ServiceUnavailableError,
    );
    down = false;
    expect((await BusybarService.steamProfile(KEY, id)).avatar).not.toBeNull();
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

  test("Steam's 400 for a non-profile SteamID is a 404", async () => {
    globalThis.fetch = steam({
      GetPlayerSummaries: () => new Response("Bad Request", { status: 400 }),
    }) as unknown as typeof fetch;
    expect(
      await BusybarService.steamProfile(KEY, "76561190000000012").catch((e: unknown) => e),
    ).toBeInstanceOf(NotFoundError);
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
          friends: ["1", "2", "3", "4"].map((n) => ({
            steamid: `7656119000000000${n}`,
          })),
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
    expect(Object.keys(answer.friends[0])).toEqual([
      "name",
      "presence",
      "game",
      "gameId",
      "avatar",
      "face",
    ]);
    expect(answer.friends.every((f) => f.avatar?.startsWith("! XPM2\n14 14 "))).toBe(true);
    expect(answer.friends.every((f) => f.face?.startsWith("! XPM2\n7 7 "))).toBe(true);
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
});

describe("BusybarSteamLive.now", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    setSystemTime();
  });
  const KEY = "0123456789ABCDEF0123456789ABCDEF";

  /** A fake Steam where you play `playing` (or nothing) and the library has two games played before */
  const you = (state: { playing: { id: string; name: string } | null }, overrides = {}) =>
    live({
      GetPlayerSummaries: () =>
        json({
          response: {
            players: [
              state.playing
                ? { personastate: 1, gameid: state.playing.id, gameextrainfo: state.playing.name }
                : { personastate: 3 },
            ],
          },
        }),
      GetOwnedGames: () =>
        json({
          response: {
            games: [
              { appid: 1, name: "Old", rtime_last_played: 1_000, img_icon_url: "abc" },
              { appid: 2, name: "Recent", rtime_last_played: 5_000, img_icon_url: "abc" },
              { appid: 3, name: "Never", rtime_last_played: 0 },
            ],
          },
        }),
      ...overrides,
    }) as unknown as typeof fetch;

  test("in a game: the game with its icon, achievements and since when", async () => {
    setSystemTime(new Date("2026-01-01T00:00:00Z"));
    globalThis.fetch = you({ playing: { id: "1086940", name: "Baldur's Gate 3" } });
    const now = await BusybarSteamLive.now(KEY, "76561190000000201");
    expect(now.presence).toBe("play");
    expect(now.last).toBeNull();
    expect(now.game).toMatchObject({
      appId: 1086940,
      name: "Baldur's Gate 3",
      since: 1767225600,
      achievements: { done: 2, total: 3, last: "Latest" },
    });
    expect(now.game?.icon?.startsWith("! XPM2\n14 14 ")).toBe(true);

    // a minute later the same session goes on: it still started at the first look
    setSystemTime(new Date("2026-01-01T00:01:00Z"));
    expect((await BusybarSteamLive.now(KEY, "76561190000000201")).game?.since).toBe(1767225600);
  });

  test("not in a game: the game played last by Steam's library, not by playtime", async () => {
    globalThis.fetch = you({ playing: null });
    expect(await BusybarSteamLive.now(KEY, "76561190000000202")).toEqual({
      presence: "away",
      game: null,
      last: { name: "Recent", at: 5_000 },
    });
  });

  test("a game that just ended is the last one, before the library knows", async () => {
    const state: { playing: { id: string; name: string } | null } = {
      playing: { id: "570", name: "Dota 2" },
    };
    setSystemTime(new Date("2026-01-01T00:00:00Z"));
    globalThis.fetch = you(state);
    await BusybarSteamLive.now(KEY, "76561190000000203");
    state.playing = null;
    setSystemTime(new Date("2026-01-01T00:01:00Z")); // past the status cache
    expect((await BusybarSteamLive.now(KEY, "76561190000000203")).last).toEqual({
      name: "Dota 2",
      at: 1767225660,
    });
  });

  test("a private library has no last game, and that is not an error", async () => {
    globalThis.fetch = you({ playing: null }, { GetOwnedGames: () => json({ response: {} }) });
    expect((await BusybarSteamLive.now(KEY, "76561190000000204")).last).toBeNull();
  });

  test("a game without achievements or outside the library still answers", async () => {
    globalThis.fetch = you(
      { playing: { id: "570", name: "Dota 2" } },
      {
        GetOwnedGames: () => json({ response: {} }),
        GetPlayerAchievements: () => new Response("Requested app has no stats", { status: 400 }),
      },
    );
    expect((await BusybarSteamLive.now(KEY, "76561190000000205")).game).toEqual({
      appId: 570,
      name: "Dota 2",
      since: expect.any(Number),
      icon: null,
      achievements: null,
    });
  });

  test("an unknown SteamID is a 404", async () => {
    globalThis.fetch = live({
      GetPlayerSummaries: () => json({ response: { players: [] } }),
    }) as unknown as typeof fetch;
    expect(
      await BusybarSteamLive.now(KEY, "76561190000000206").catch((e: unknown) => e),
    ).toBeInstanceOf(NotFoundError);
  });
});
