import { Elysia, t } from "elysia";

import { catalogFacts } from "@/modules/busybar/catalog";
import { steamIdOf } from "@/modules/busybar/profileId";
import { steamIdQuery, steamKeyOf } from "@/modules/busybar/request";
import { BusybarSteamSales } from "@/modules/busybar/sales";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks when its Sales tab opens and every half hour while it stays open; answers are cached for half an hour
const salesLimiter = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });

/** Games on the caller's Steam wishlist on sale now, laid out for the BUSY Bar app "Lazy Gaben" */
export const getBusybarSteamSales = new Elysia().get(
  "/busybar/steam/sales",
  { query: t.Object(steamIdQuery) },
  async ({ query, request, server }) => {
    const apiKey = steamKeyOf(request);
    salesLimiter.check(`${clientKey({ request, server })}:${query.steamid.trim().toLowerCase()}`);
    const steamId = await steamIdOf(apiKey, query.steamid);
    // Cloudflare's guess of the bar's country, for prices when the Steam profile hides its own; two letters or nothing
    const cf = request.headers.get("cf-ipcountry")?.toUpperCase() ?? "";
    const fromCountry = /^[A-Z]{2}$/.test(cf) && cf !== "XX" && cf !== "T1" ? cf : null;
    return BusybarSteamSales.sales(apiKey, steamId, catalogFacts, fromCountry);
  },
);
