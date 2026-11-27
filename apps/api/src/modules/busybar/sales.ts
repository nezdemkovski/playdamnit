import { ascii, fit, textWidth, wrap, type BarFont } from "@/modules/busybar/fonts";
import { cacheKey, iconOf, memo, steamGet, SteamPrivateError } from "@/modules/busybar/service";

// The BUSY Bar's Sales tab: games on the caller's Steam wishlist that are on sale now, the biggest discount first,
// each with a card of what the catalog knows about it. Everything is laid out here, with the bar's own font widths,
// so the bar only draws the lines it gets: no wrapping, measuring or formatting on a 128 KiB heap.

/** How many games the bar lists: its page dots fit about ten, and nobody turns the wheel through forty */
export const SALES_MAX = 10;
const SALES_TTL_MS = 30 * 60_000;
/** GetItems takes this many apps per request */
const ITEMS_PER_CALL = 100;
/** Lines of a card's summary at most: about a minute of turning the wheel; it ends on a whole sentence */
const SUMMARY_LINES_MAX = 16;

// The bar's layout: a list screen's lines run 49 px beside the picture; a card's lines run 66 px, the whole width
// but for the arrows on the right
const LIST_W = 49;
const CARD_W = 66;

export interface CatalogFacts {
  developer: string | null;
  year: number | null;
  genres: string[];
  modes: string[];
  summary: string | null;
  /** Seconds */
  timeToBeat: { normally: number | null; completely: number | null } | null;
}

/** The catalog's facts for Steam apps, by app id; apps it does not know are left out */
export type FactsLookup = (appIds: number[]) => Promise<Map<number, CatalogFacts>>;

/** title: the game's name; fact: a short grey line; accent: the one line in colour; body: the summary; gap: blank */
export type CardLineKind = "title" | "fact" | "accent" | "body" | "gap";

export interface BusybarCardLine {
  text: string;
  font: Extract<BarFont, "small" | "normal" | "bold">;
  kind: CardLineKind;
}

export interface BusybarSaleGame {
  name: string;
  /** "-90%" */
  discount: string;
  /** In the profile's currency, as the bar's fonts can draw it ("3,49 EUR"), without the currency when it would not fit */
  price: string;
  /** Steam's icon as XPM2 14×14 */
  icon: string | null;
  /** The card's lines in order; a title in bold or normal fills a screen on its own, the others go two to a screen */
  card: BusybarCardLine[];
}

export interface BusybarSales {
  /** Games on sale on the wishlist, also those past the first ten */
  total: number;
  /** The first screen's two lines; null when nothing is on sale */
  summary: { title: string; line: string } | null;
  games: BusybarSaleGame[];
  /** The wishlist is private: Steam tells nothing */
  private: boolean;
}

interface StoreItem {
  appid?: number;
  name?: string;
  best_purchase_option?: {
    discount_pct?: number;
    formatted_final_price?: string;
  };
  assets?: { community_icon?: string };
}

// Currency signs the bar's fonts lack, as the codes people know them by
const CURRENCY: [RegExp, string][] = [
  [/€/g, " EUR "],
  [/£/g, " GBP "],
  [/¥/g, " JPY "],
  [/₽/g, " RUB "],
  [/₴/g, " UAH "],
  [/₩/g, " KRW "],
  [/₹/g, " INR "],
  [/zł/g, " PLN "],
];

/** Steam's formatted price in ASCII: "3,49€" → "3,49 EUR", "£4.99" → "4.99 GBP" */
export const asciiPrice = (formatted: string): string => {
  let text = formatted;
  let code = "";
  for (const [sign, name] of CURRENCY) {
    if (sign.test(text)) {
      code = name.trim();
      text = text.replace(sign, " ");
    }
  }
  const amount = ascii(text);
  return code ? `${amount} ${code}` : amount;
};

/** The price beside the discount on a list screen; the currency goes when both would not fit */
export const priceBeside = (discount: string, price: string): string => {
  // the discount and its price belong together: 2 px apart
  const room = LIST_W - textWidth(discount, "small") - 2;
  return textWidth(price, "small") <= room ? price : price.replace(/\s*[A-Z]{3}$/, "");
};

/** A summary wrapped to the card; a long one ends at the last whole sentence that fits the limit */
export const summaryLines = (summary: string): string[] => {
  const all = wrap(summary, CARD_W);
  if (all.length <= SUMMARY_LINES_MAX) return all;
  const head = all.slice(0, SUMMARY_LINES_MAX).join(" ");
  const end = head.lastIndexOf(". ");
  return wrap(end > 0 ? head.slice(0, end + 1) : head, CARD_W).slice(0, SUMMARY_LINES_MAX);
};

const hours = (seconds: number) => Math.max(1, Math.round(seconds / 3600));

/** A game's card: its name, then the catalog's facts one to a line, then its summary wrapped to the screen */
export const cardLines = (name: string, facts: CatalogFacts | undefined): BusybarCardLine[] => {
  const lines: BusybarCardLine[] = [];
  const title = ascii(name);
  // The name alone in a bigger font when it fits (one line, as the guidelines put it); wrapped in small otherwise
  const big = (["bold", "normal"] as const).find((font) => textWidth(title, font) <= CARD_W);
  if (big) lines.push({ text: title, font: big, kind: "title" });
  else for (const text of wrap(title, CARD_W)) lines.push({ text, font: "small", kind: "title" });
  if (!facts) return lines;

  const fact = (text: string, kind: CardLineKind = "fact") => {
    const line = fit(text, CARD_W);
    if (line) lines.push({ text: line, font: "small", kind });
  };
  if (facts.developer) fact(facts.developer);
  const genre = facts.genres[0]?.replace(/\s*\(.*\)$/, "") ?? null;
  const yearAndGenre = [facts.year, genre].filter(Boolean).join(", ");
  if (yearAndGenre) fact(yearAndGenre);
  // How it is played: the one line in colour
  const coop = facts.modes.includes("Co-operative");
  const split = facts.modes.includes("Split screen");
  const solo = facts.modes.includes("Single player");
  if (facts.modes.length) {
    fact(
      coop
        ? split
          ? "Co-op, split screen"
          : solo
            ? "Co-op or solo"
            : "Co-op only"
        : facts.modes.includes("Multiplayer")
          ? "Multiplayer"
          : "Single player",
      "accent",
    );
  }
  // Time to beat only where the catalog has one
  const normally = facts.timeToBeat?.normally;
  const completely = facts.timeToBeat?.completely;
  if (normally) {
    fact(`${hours(normally)}h to beat`);
    if (completely && hours(completely) > hours(normally)) fact(`${hours(completely)}h for 100%`);
  }
  if (facts.summary) {
    lines.push({ text: "", font: "small", kind: "gap" });
    for (const text of summaryLines(facts.summary))
      lines.push({ text, font: "small", kind: "body" });
  }
  return lines;
};

const askSales = async (
  apiKey: string,
  steamId: string,
  lookup: FactsLookup,
  fromCountry: string | null,
): Promise<BusybarSales> => {
  // Prices in the profile's currency: its country when public, else the country the bar asks from, else US dollars
  const [summary, wishlist] = await Promise.all([
    steamGet<{ response: { players: { loccountrycode?: string }[] } }>(
      apiKey,
      "/ISteamUser/GetPlayerSummaries/v2/",
      { steamids: steamId },
    ),
    steamGet<{ response?: { items?: { appid: number }[] } }>(
      apiKey,
      "/IWishlistService/GetWishlist/v1/",
      { steamid: steamId },
      { privateIs401: true },
    ).catch((error: unknown) => {
      if (error instanceof SteamPrivateError) return null;
      throw error;
    }),
  ]);
  if (!wishlist) return { total: 0, summary: null, games: [], private: true };
  const country = summary.response.players[0]?.loccountrycode ?? fromCountry ?? "US";
  const appIds = (wishlist.response?.items ?? []).map((item) => item.appid);

  const chunks: number[][] = [];
  for (let k = 0; k < appIds.length; k += ITEMS_PER_CALL) {
    chunks.push(appIds.slice(k, k + ITEMS_PER_CALL));
  }
  const answers = await Promise.all(
    chunks.map((chunk) =>
      steamGet<{ response?: { store_items?: StoreItem[] } }>(
        apiKey,
        "/IStoreBrowseService/GetItems/v1/",
        {
          input_json: JSON.stringify({
            ids: chunk.map((appid) => ({ appid })),
            context: { language: "english", country_code: country },
            data_request: { include_assets: true },
          }),
        },
      ),
    ),
  );
  const onSale = answers
    .flatMap((a) => a.response?.store_items ?? [])
    .filter((item) => item.appid && (item.best_purchase_option?.discount_pct ?? 0) > 0)
    .map((item) => ({
      appId: item.appid!,
      name: ascii(item.name ?? `App ${item.appid}`),
      pct: item.best_purchase_option!.discount_pct!,
      price: asciiPrice(item.best_purchase_option!.formatted_final_price ?? ""),
      icon: item.assets?.community_icon,
    }))
    .toSorted((a, b) => b.pct - a.pct || a.name.localeCompare(b.name));

  const shown = onSale.slice(0, SALES_MAX);
  // A catalog that cannot be read leaves the cards with names only; the sales are still served
  const [facts, icons] = await Promise.all([
    lookup(shown.map((g) => g.appId)).catch(() => new Map<number, CatalogFacts>()),
    Promise.all(shown.map((g) => iconOf(g.appId, g.icon))),
  ]);

  const games = shown.map((g, k): BusybarSaleGame => {
    const discount = `-${g.pct}%`;
    return {
      name: g.name,
      discount,
      price: priceBeside(discount, g.price),
      icon: icons[k],
      card: cardLines(g.name, facts.get(g.appId)),
    };
  });
  return {
    total: onSale.length,
    summary: games.length ? { title: `${onSale.length} ON SALE`, line: "in wishlist" } : null,
    games,
    private: false,
  };
};

const salesMemo = memo<BusybarSales>(() => SALES_TTL_MS);

export abstract class BusybarSteamSales {
  /** Games on the caller's wishlist on sale now, the biggest discount first, each with its card */
  /**
   * `fromCountry`: the two-letter country the request comes from (Cloudflare's CF-IPCountry), for prices when the
   * Steam profile does not show its country
   */
  static sales(
    apiKey: string,
    steamId: string,
    lookup: FactsLookup,
    fromCountry: string | null = null,
  ): Promise<BusybarSales> {
    return salesMemo(cacheKey(apiKey, steamId), () =>
      askSales(apiKey, steamId, lookup, fromCountry),
    );
  }
}
