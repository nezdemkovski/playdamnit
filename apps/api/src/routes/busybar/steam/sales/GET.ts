import { Elysia, t } from "elysia";

import { catalogFacts } from "@/modules/busybar/catalog";
import { steamIdOf } from "@/modules/busybar/profileId";
import { steamIdQuery, steamKeyOf } from "@/modules/busybar/request";
import { BusybarSteamSales } from "@/modules/busybar/sales";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks when its Sales tab opens and every half hour while it stays open; answers are cached for half an hour
const salesLimiter = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });

const cardLimiter = createRateLimiter({ limit: 60, windowMs: 10 * 60_000 });

const caller = async (
  request: Request,
  server: Parameters<typeof clientKey>[0]["server"],
  profile: string,
  limiter = salesLimiter,
) => {
  const apiKey = steamKeyOf(request);
  limiter.check(`${clientKey({ request, server })}:${profile.trim().toLowerCase()}`);
  const steamId = await steamIdOf(apiKey, profile);
  // Cloudflare's guess of the bar's country, for prices when the Steam profile hides its own.
  const cf = request.headers.get("cf-ipcountry")?.toUpperCase() ?? "";
  const country = /^[A-Z]{2}$/.test(cf) && cf !== "XX" && cf !== "T1" ? cf : null;
  return { apiKey, steamId, country };
};

/** Games on the caller's Steam wishlist on sale now, laid out for Lazy Gaben. */
export const getBusybarSteamSales = new Elysia()
  .get(
    "/busybar/steam/sales",
    { query: t.Object(steamIdQuery) },
    async ({ query, request, server }) => {
      const { apiKey, steamId, country } = await caller(request, server, query.steamid);
      return BusybarSteamSales.sales(apiKey, steamId, country);
    },
  )
  .get(
    "/busybar/steam/sales/card",
    {
      query: t.Object({
        ...steamIdQuery,
        appid: t.Integer({ minimum: 1, maximum: 4_294_967_295 }),
      }),
    },
    async ({ query, request, server }) => {
      const { apiKey, steamId, country } = await caller(
        request,
        server,
        query.steamid,
        cardLimiter,
      );
      return BusybarSteamSales.card(apiKey, steamId, query.appid, catalogFacts, country);
    },
  );
