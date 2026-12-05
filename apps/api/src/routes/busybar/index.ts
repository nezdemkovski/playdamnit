import { Elysia, t } from "elysia";
import { getConfig } from "@/config";
import { betterAuth, UNAUTHORIZED } from "@/lib/betterAuth";
import { catalogFacts } from "@/modules/busybar/catalog";
import {
  busybarDevicesFor,
  busybarSteamId,
  linkedSteamId,
  revokeBusybarDevices,
} from "@/modules/busybar/device";
import { BusybarSteamSales } from "@/modules/busybar/sales";
import { BusybarService, BusybarSteamLive } from "@/modules/busybar/service";
import { HttpHeader } from "@/utils/enums";
import { ServiceUnavailableError } from "@/utils/errors";
import { createRateLimiter } from "@/utils/rateLimit";
import { steamPairingRoutes } from "./steam-pairing";

const rateLimit = (limit: number) => createRateLimiter({ limit, windowMs: 10 * 60_000 });
const profileLimit = rateLimit(10);
const nowLimit = rateLimit(40);
const friendsLimit = rateLimit(30);
const salesLimit = rateLimit(20);
const cardLimit = rateLimit(60);

function countryOf(request: Request) {
  const country = request.headers.get("cf-ipcountry")?.toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "T1" ? country : null;
}

const deviceAuth = new Elysia({ name: "busybar-device-auth" }).macro({
  device: {
    async derive({ request, status, set }) {
      set.headers[HttpHeader.CacheControl] = "private, no-store";
      const steamId = await busybarSteamId(request.headers.get(HttpHeader.Authorization));
      if (!steamId) return status(401, UNAUTHORIZED);
      const apiKey = getConfig().steamApiKey;
      if (!apiKey) throw new ServiceUnavailableError("Steam is not configured");
      return { steamId, apiKey };
    },
  },
});

export const busybarRoutes = new Elysia()
  .use(betterAuth)
  .use(steamPairingRoutes)
  .use(deviceAuth)
  .get("/me/devices", { auth: true }, ({ user, set }) => {
    set.headers[HttpHeader.CacheControl] = "private, no-store";
    return busybarDevicesFor(user.id);
  })
  .get("/me/busybar", { auth: true }, async ({ user }) => ({
    steamLinked: Boolean(await linkedSteamId(user.id)),
  }))
  .delete("/me/busybar", { auth: true }, async ({ user, status }) => {
    await revokeBusybarDevices(user.id);
    return status(204, null);
  })
  .group("/busybar", (bar) =>
    bar
      .get("/profile", { device: true }, ({ apiKey, steamId }) => {
        profileLimit.check(steamId);
        return BusybarService.steamProfile(apiKey, steamId);
      })
      .get("/now", { device: true }, ({ apiKey, steamId }) => {
        nowLimit.check(steamId);
        return BusybarSteamLive.now(apiKey, steamId);
      })
      .get("/friends", { device: true }, ({ apiKey, steamId }) => {
        friendsLimit.check(steamId);
        return BusybarSteamLive.friends(apiKey, steamId);
      })
      .get("/sales", { device: true }, ({ request, apiKey, steamId }) => {
        salesLimit.check(steamId);
        return BusybarSteamSales.sales(apiKey, steamId, countryOf(request));
      })
      .get(
        "/sales/card",
        {
          device: true,
          query: t.Object({ appid: t.Integer({ minimum: 1, maximum: 4_294_967_295 }) }),
        },
        ({ query, request, apiKey, steamId }) => {
          cardLimit.check(steamId);
          return BusybarSteamSales.card(
            apiKey,
            steamId,
            query.appid,
            catalogFacts,
            countryOf(request),
          );
        },
      ),
  );
