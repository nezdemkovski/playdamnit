import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Elysia, t } from "elysia";
import { getConfig } from "@/config";
import { approveSteamGrant, BUSYBAR_PAGE, pendingSteamGrant } from "@/modules/busybar/device";
import { steamLoginUrl, verifySteamLogin } from "@/modules/steam/openid";
import { HttpHeader } from "@/utils/enums";
import { clientKey, createRateLimiter } from "@/utils/rateLimit";

const STEAM_PATH = "/busybar/pair/steam";
const CALLBACK_PATH = STEAM_PATH + "/callback";
const NONCE_COOKIE = "busybar_steam_pair";
const PAIRING_SECONDS = 10 * 60;
const starts = createRateLimiter({ limit: 6, windowMs: PAIRING_SECONDS * 1_000 });
const baseUrl = () => getConfig().betterAuthUrl;
const callbackUrl = () => new URL("/api" + CALLBACK_PATH, baseUrl());
const digest = (id: string, nonce: string) =>
  createHash("sha256").update(id).update(".").update(nonce).digest();

enum PairingResult {
  Connected = "connected",
  Failed = "failed",
  InvalidCode = "invalid-code",
}

function pairingPage(result: PairingResult) {
  const page = new URL(BUSYBAR_PAGE, baseUrl());
  page.searchParams.set("pairing", result);
  return page.toString();
}

function browserGrant(state: string | undefined, nonce: unknown) {
  if (!state || typeof nonce !== "string") return null;
  const [id, proof, extra] = state.split(".");
  if (!id || !proof || extra !== undefined) return null;
  const claimed = Buffer.from(proof, "base64url");
  const expected = digest(id, nonce);
  return claimed.length === expected.length && timingSafeEqual(claimed, expected) ? id : null;
}

function signedIdentity(query: Record<string, string>, expectedReturnTo: string) {
  const signed = query["openid.signed"]?.split(",") ?? [];
  return (
    query["openid.return_to"] === expectedReturnTo &&
    query["openid.identity"] === query["openid.claimed_id"] &&
    ["return_to", "claimed_id", "identity", "op_endpoint", "response_nonce"].every((field) =>
      signed.includes(field),
    )
  );
}

export const steamPairingRoutes = new Elysia()
  .get(
    STEAM_PATH,
    { query: t.Object({ code: t.String({ pattern: "^[A-Z0-9]{8}$" }) }) },
    async ({ query, request, server, cookie, set, redirect }) => {
      set.headers[HttpHeader.CacheControl] = "no-store";
      starts.check(clientKey({ request, server }));
      const grant = await pendingSteamGrant(query.code);
      if (!grant) return redirect(pairingPage(PairingResult.InvalidCode));

      const nonce = randomBytes(32).toString("base64url");
      const callback = callbackUrl();
      callback.searchParams.set("state", grant + "." + digest(grant, nonce).toString("base64url"));
      cookie[NONCE_COOKIE]!.set({
        value: nonce,
        path: "/api" + CALLBACK_PATH,
        httpOnly: true,
        secure: callback.protocol === "https:",
        sameSite: "lax",
        maxAge: PAIRING_SECONDS,
      });
      return redirect(steamLoginUrl(callback.toString()));
    },
  )
  .get(
    CALLBACK_PATH,
    { query: t.Record(t.String(), t.String()) },
    async ({ query, cookie, set, redirect }) => {
      set.headers[HttpHeader.CacheControl] = "no-store";
      const nonce = cookie[NONCE_COOKIE];
      const id = browserGrant(query.state, nonce?.value);
      if (!id || !nonce) return redirect(pairingPage(PairingResult.Failed));

      const callback = callbackUrl();
      callback.searchParams.set("state", query.state!);
      nonce.set({ value: "", path: "/api" + CALLBACK_PATH, maxAge: 0 });
      if (!signedIdentity(query, callback.toString()))
        return redirect(pairingPage(PairingResult.Failed));

      const steamId = await verifySteamLogin(query, callback.toString()).catch(() => null);
      if (!steamId) return redirect(pairingPage(PairingResult.Failed));
      const approved = await approveSteamGrant(id, steamId);
      return redirect(pairingPage(approved ? PairingResult.Connected : PairingResult.InvalidCode));
    },
  );
