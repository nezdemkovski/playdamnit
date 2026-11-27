import { Elysia, t } from "elysia";

import { steamIdOf } from "@/modules/busybar/profileId";
import { steamIdQuery, steamKeyOf } from "@/modules/busybar/request";
import { BusybarSteamLive } from "@/modules/busybar/service";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks about once a minute while its friends screen is open; answers are cached for a minute
const friendsLimiter = createRateLimiter({ limit: 30, windowMs: 10 * 60_000 });

/** The caller's Steam friends who are not offline, with game and avatar, for the BUSY Bar app "Steam Now" */
export const getBusybarSteamFriends = new Elysia().get(
  "/busybar/steam/friends",
  { query: t.Object(steamIdQuery) },
  async ({ query, request, server }) => {
    const apiKey = steamKeyOf(request);
    friendsLimiter.check(`${clientKey({ request, server })}:${query.steamid.trim().toLowerCase()}`);
    const steamId = await steamIdOf(apiKey, query.steamid);
    return BusybarSteamLive.friends(apiKey, steamId);
  },
);
