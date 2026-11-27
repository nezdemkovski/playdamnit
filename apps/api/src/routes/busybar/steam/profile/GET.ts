import { Elysia, t } from "elysia";

import { BusybarService } from "@/modules/busybar/service";
import { BadRequestError } from "@/utils/errors";
import { HttpHeader } from "@/utils/enums";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

// A bar asks about once a day; the limit only keeps the proxy from being used as a free Steam relay
const profileLimiter = createRateLimiter({ limit: 10, windowMs: 10 * 60_000 });

const STEAM_ID = /^\d{17}$/;
const STEAM_KEY = /^[0-9A-Fa-f]{32}$/;

/** Steam profile numbers and avatar for the BUSY Bar app "Steam Now", with the caller's own Steam key */
export const getBusybarSteamProfile = new Elysia().get(
  "/busybar/steam/profile",
  { query: t.Object({ steamid: t.String({ pattern: STEAM_ID.source }) }) },
  ({ query, request, server }) => {
    // Checked by hand: a schema error would echo the value, and the value is a secret
    const apiKey = (request.headers.get(HttpHeader.SteamKey) ?? "").trim();
    if (!STEAM_KEY.test(apiKey)) throw new BadRequestError("A Steam Web API key is required");
    profileLimiter.check(`${clientKey({ request, server })}:${query.steamid}`);
    return BusybarService.steamProfile(apiKey, query.steamid);
  },
);
