import { Elysia, t } from "elysia";

import { steamIdQuery, steamKeyOf } from "@/modules/busybar/request";
import { BusybarSteamLive } from "@/modules/busybar/service";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks when a game starts and every few minutes while it runs; answers are cached for two minutes
const gameLimiter = createRateLimiter({ limit: 30, windowMs: 10 * 60_000 });

/** One game for the caller: Steam icon, playtime and achievements, for the BUSY Bar app "Steam Now" */
export const getBusybarSteamGame = new Elysia().get(
  "/busybar/steam/game",
  {
    query: t.Object({ ...steamIdQuery, appid: t.Numeric({ minimum: 1, maximum: 4_294_967_295 }) }),
  },
  ({ query, request, server }) => {
    const apiKey = steamKeyOf(request);
    gameLimiter.check(`${clientKey({ request, server })}:${query.steamid}`);
    return BusybarSteamLive.game(apiKey, query.steamid, query.appid);
  },
);
