import { Elysia, t } from "elysia";

import { steamIdQuery, steamKeyOf } from "@/modules/busybar/request";
import { BusybarService } from "@/modules/busybar/service";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks about once a day; the limit only keeps the proxy from being used as a free Steam relay
const profileLimiter = createRateLimiter({ limit: 10, windowMs: 10 * 60_000 });

/** Steam profile numbers and avatar for the BUSY Bar app "Steam Now", with the caller's own Steam key */
export const getBusybarSteamProfile = new Elysia().get(
  "/busybar/steam/profile",
  { query: t.Object(steamIdQuery) },
  ({ query, request, server }) => {
    const apiKey = steamKeyOf(request);
    profileLimiter.check(`${clientKey({ request, server })}:${query.steamid}`);
    return BusybarService.steamProfile(apiKey, query.steamid);
  },
);
