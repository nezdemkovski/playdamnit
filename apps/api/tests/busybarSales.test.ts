import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";

import { getBusybarSteamSales } from "@/routes/busybar/steam/sales/GET";
import { fit, textWidth, wrap } from "@/modules/busybar/fonts";
import {
  asciiPrice,
  BusybarSteamSales,
  cardLines,
  priceBeside,
  SALES_MAX,
  summaryLines,
  type CatalogFacts,
} from "@/modules/busybar/sales";

const ICON = new Uint8Array(
  readFileSync(new URL("./fixtures/busybar-avatar.jpg", import.meta.url)),
);
const KEY = "0123456789ABCDEF0123456789ABCDEF";

describe("bar fonts", () => {
  test("measures text the way the bar draws it", () => {
    expect(textWidth("It Takes Two", "small")).toBe(43);
    expect(textWidth("It Takes Two", "bold")).toBeGreaterThan(textWidth("It Takes Two", "normal"));
    // what the bar cannot draw takes no room
    expect(textWidth("Survivor™", "small")).toBe(textWidth("Survivor", "small"));
  });

  test("wraps between words and keeps every line inside the width", () => {
    const lines = wrap("A couple close to divorce has to work together to get home.", 66);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.every((l) => textWidth(l, "small") <= 66)).toBe(true);
    expect(lines.join(" ")).toBe("A couple close to divorce has to work together to get home.");
  });

  test("fits a fact on one line by dropping words from its end", () => {
    const line = fit("2021, Role-playing Strategy Adventure Platform", 66);
    expect(textWidth(line, "small")).toBeLessThanOrEqual(66);
    expect(line.startsWith("2021, ")).toBe(true);
    expect(line.endsWith(",")).toBe(false);
  });
});

describe("sale prices", () => {
  test("ASCII prices with the currency as a code", () => {
    expect(asciiPrice("3,49€")).toBe("3,49 EUR");
    expect(asciiPrice("£4.99")).toBe("4.99 GBP");
    expect(asciiPrice("$19.99")).toBe("$19.99");
  });

  test("the currency goes only when the price would not fit beside the discount", () => {
    expect(priceBeside("-90%", "3,49 EUR")).toBe("3,49 EUR");
    expect(priceBeside("-75%", "14,99 EUR")).toBe("14,99");
  });
});

const FACTS: CatalogFacts = {
  developer: "Hazelight Studios",
  year: 2021,
  genres: ["Puzzle", "Adventure"],
  modes: ["Multiplayer", "Co-operative", "Split screen"],
  summary: "A couple close to divorce has to work together to get home, in co-op only.",
  timeToBeat: { normally: 52_316, completely: 71_617 },
};

describe("summaries", () => {
  test("a long summary ends on a whole sentence within the limit", () => {
    const sentence = "This sentence is here to make the summary long enough to cut. ";
    const lines = summaryLines(sentence.repeat(20));
    expect(lines.length).toBeLessThanOrEqual(16);
    expect(lines.at(-1)?.endsWith(".")).toBe(true);
  });
});

describe("game cards", () => {
  test("a short name alone in a big font, then facts, the co-op line, time to beat and the summary", () => {
    const lines = cardLines("It Takes Two", FACTS);
    expect(lines[0]).toEqual({ text: "It Takes Two", font: "normal", kind: "title" });
    expect(lines.slice(1, 6).map((l) => [l.text, l.kind])).toEqual([
      ["Hazelight Studios", "fact"],
      ["2021, Puzzle", "fact"],
      ["Co-op, split screen", "accent"],
      ["15h to beat", "fact"],
      ["20h for 100%", "fact"],
    ]);
    expect(lines[6].kind).toBe("gap");
    expect(lines.slice(7).every((l) => l.kind === "body" && textWidth(l.text, "small") <= 66)).toBe(
      true,
    );
  });

  test("a long name wraps in small; no time to beat when the catalog has none", () => {
    const lines = cardLines("What Remains of Edith Finch", { ...FACTS, timeToBeat: null });
    expect(lines.filter((l) => l.kind === "title").every((l) => l.font === "small")).toBe(true);
    expect(lines.some((l) => l.text.includes("to beat"))).toBe(false);
  });

  test("a game outside the catalog has only its name", () => {
    expect(cardLines("GreedFall", undefined)).toEqual([
      { text: "GreedFall", font: "bold", kind: "title" },
    ]);
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake Steam: a wishlist of `count` games, every third one on sale at a rising discount */
const steam = (count: number, overrides: Record<string, () => Response> = {}) =>
  mock(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    for (const [path, answer] of Object.entries(overrides))
      if (url.pathname.includes(path)) return answer();
    if (url.hostname.startsWith("media")) return new Response(ICON);
    if (url.pathname.includes("GetPlayerSummaries"))
      return json({ response: { players: [{ loccountrycode: "NL" }] } });
    if (url.pathname.includes("GetWishlist"))
      return json({
        response: { items: Array.from({ length: count }, (_, k) => ({ appid: 1000 + k })) },
      });
    if (url.pathname.includes("GetItems")) {
      const body = JSON.parse(url.searchParams.get("input_json") ?? "{}");
      expect(body.context.country_code).toBe("NL");
      return json({
        response: {
          store_items: body.ids.map(({ appid }: { appid: number }) => ({
            appid,
            name: `Game ${appid}`,
            best_purchase_option:
              appid % 3 === 0
                ? { discount_pct: 10 + (appid % 80), formatted_final_price: "3,49€" }
                : { formatted_final_price: "19,99€" },
            assets: { community_icon: `icon${appid}` },
          })),
        },
      });
    }
    return json({}, 404);
  });

describe("BusybarSteamSales", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("the biggest discounts first, ten at most with icons; fetch only the opened card", async () => {
    const fetchMock = steam(250);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const lookup = mock(async (ids: number[]) => new Map(ids.map((id) => [id, FACTS])));
    const id = "76561190000000201";
    const sales = await BusybarSteamSales.sales(KEY, id);
    expect(lookup).not.toHaveBeenCalled();

    const onSale = Array.from({ length: 250 }, (_, k) => 1000 + k).filter(
      (appId) => appId % 3 === 0,
    );
    expect(sales.total).toBe(onSale.length);
    expect(sales.games).toHaveLength(SALES_MAX);
    const pcts = sales.games.map((g) => Number(g.discount.slice(1, -1)));
    expect(pcts).toEqual(pcts.toSorted((a, b) => b - a));
    expect(sales.summary).toEqual({ title: `${onSale.length} ON SALE`, line: "in wishlist" });
    expect(sales.games[0].price).toBe("3,49 EUR");
    expect(sales.games.every((g) => g.icon?.startsWith("! XPM2\n14 14 "))).toBe(true);
    expect(sales.games[0]).not.toHaveProperty("card");
    const { appId } = sales.games[0];
    expect(onSale).toContain(appId);
    const card = await BusybarSteamSales.card(KEY, id, appId, lookup);
    expect(card.appId).toBe(appId);
    expect(card.lines[1].text).toBe("Hazelight Studios");
    await expect(BusybarSteamSales.card(KEY, id, 1, lookup)).rejects.toThrow("no longer");
    // 250 apps take three store requests; the card reuses the list and looks up just one game.
    const storeCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("GetItems"));
    expect(storeCalls).toHaveLength(3);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0]).toEqual([appId]);
  });

  test("the card route converts the query parameter to a Steam app ID", async () => {
    const card = spyOn(BusybarSteamSales, "card").mockResolvedValue({ appId: 1200, lines: [] });
    try {
      const response = await getBusybarSteamSales.handle(
        new Request(
          "http://localhost/busybar/steam/sales/card?steamid=76561190000000208&appid=1200",
          {
            headers: { "X-Steam-Key": KEY },
          },
        ),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ appId: 1200, lines: [] });
      expect(card.mock.calls[0][2]).toBe(1200);
    } finally {
      card.mockRestore();
    }
  });

  test("prices in the country the bar asks from when the profile hides its own", async () => {
    globalThis.fetch = steam(6, {
      GetPlayerSummaries: () => json({ response: { players: [{}] } }),
    }) as unknown as typeof fetch;
    // the fake store checks country_code is NL
    const sales = await BusybarSteamSales.sales(KEY, "76561190000000204", "NL");
    expect(sales.games.length).toBeGreaterThan(0);
  });

  test("a private wishlist is empty and says so, not an error", async () => {
    globalThis.fetch = steam(0, {
      GetWishlist: () => new Response("Unauthorized", { status: 401 }),
    }) as unknown as typeof fetch;
    const sales = await BusybarSteamSales.sales(KEY, "76561190000000202");
    expect(sales).toEqual({ total: 0, summary: null, games: [], private: true });
  });

  test("a catalog that fails leaves cards with names only", async () => {
    globalThis.fetch = steam(9) as unknown as typeof fetch;
    const id = "76561190000000203";
    const sales = await BusybarSteamSales.sales(KEY, id);
    const card = await BusybarSteamSales.card(KEY, id, sales.games[0].appId, async () => {
      throw new Error("database down");
    });
    expect(card.lines).toHaveLength(1);
    expect(card.lines[0].kind).toBe("title");
  });
});
