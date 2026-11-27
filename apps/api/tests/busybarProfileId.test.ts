import { afterEach, describe, expect, mock, test } from "bun:test";

import { parseProfile, steamIdOf } from "@/modules/busybar/profileId";
import { BadRequestError, NotFoundError } from "@/utils/errors";

const KEY = "0123456789ABCDEF0123456789ABCDEF";
const ID = "76561199420922704";

describe("reading the profile people type", () => {
  test("a SteamID64, alone or in a profile link", () => {
    expect(parseProfile(ID)).toEqual({ steamId: ID });
    expect(parseProfile(` https://steamcommunity.com/profiles/${ID}/ `)).toEqual({ steamId: ID });
    expect(parseProfile(`steamcommunity.com/profiles/${ID}?l=english`)).toEqual({ steamId: ID });
  });

  test("a custom name, alone or in a profile link", () => {
    expect(parseProfile("nezdemoid")).toEqual({ customName: "nezdemoid" });
    expect(parseProfile("https://steamcommunity.com/id/nezdemoid/")).toEqual({
      customName: "nezdemoid",
    });
    expect(parseProfile("http://steamcommunity.com/id/Some_Name-1")).toEqual({
      customName: "Some_Name-1",
    });
  });

  test("anything else is not a profile", () => {
    expect(parseProfile("")).toBeNull();
    expect(parseProfile("my name with spaces")).toBeNull();
    expect(parseProfile("https://steamcommunity.com/profiles/123")).toBeNull();
    expect(parseProfile("https://example.com/id/nezdemoid")).toBeNull();
  });
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe("steamIdOf", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("a SteamID64 needs no lookup", async () => {
    const fetchMock = mock(async () => json({}));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    expect(await steamIdOf(KEY, ID)).toBe(ID);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a custom name is asked of Steam once, whatever its case", async () => {
    const fetchMock = mock(async (input: string | URL | Request) => {
      expect(new URL(String(input)).searchParams.get("vanityurl")).toBe("someone");
      return json({ response: { success: 1, steamid: ID } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    expect(await steamIdOf(KEY, "https://steamcommunity.com/id/Someone/")).toBe(ID);
    expect(await steamIdOf(KEY, "someone")).toBe(ID);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a name Steam does not know is a 404; something that is no profile a 400", async () => {
    globalThis.fetch = mock(async () =>
      json({ response: { success: 42, message: "No match" } }),
    ) as unknown as typeof fetch;
    expect(await steamIdOf(KEY, "nobody-here-123").catch((e: unknown) => e)).toBeInstanceOf(
      NotFoundError,
    );
    expect(await steamIdOf(KEY, "not a profile").catch((e: unknown) => e)).toBeInstanceOf(
      BadRequestError,
    );
  });
});
