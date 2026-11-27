import { Elysia, t } from "elysia";

import { steamIdOf } from "@/modules/busybar/profileId";
import { steamIdQuery, steamKeyOf } from "@/modules/busybar/request";
import { BusybarSteamLive } from "@/modules/busybar/service";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks once a minute (every 30 s at the most frequent setting); Steam is asked at most every 20 s
const nowLimiter = createRateLimiter({ limit: 40, windowMs: 10 * 60_000 });

/** What the caller is doing on Steam now, everything the Now tab of the BUSY Bar app "Steam Now" shows */
export const getBusybarSteamNow = new Elysia().get(
  "/busybar/steam/now",
  { query: t.Object(steamIdQuery) },
  async ({ query, request, server }) => {
    const apiKey = steamKeyOf(request);
    nowLimiter.check(`${clientKey({ request, server })}:${query.steamid.trim().toLowerCase()}`);
    const steamId = await steamIdOf(apiKey, query.steamid);
    return BusybarSteamLive.now(apiKey, steamId);
  },
);
