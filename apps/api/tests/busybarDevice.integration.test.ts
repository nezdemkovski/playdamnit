import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Elysia } from "elysia";
import { Client } from "pg";
import { z } from "zod";
import { getConfig } from "@/config";

const url = process.env.TEST_POSTGRES_URL;
const origin = "http://localhost:3030";
const email = "busybar-device@example.test";
const fixtureKey = "busybar-device-integration-test";
const steamId = "76561198000000003";
const clientId = "playdamnit-busybar";
const tokenGrant = "urn:ietf:params:oauth:grant-type:device_code";

describe.skipIf(!url)("BUSY Bar device authorization", () => {
  let pg: Client;
  let request: (path: string, init?: RequestInit) => Promise<Response>;
  let cookie: string;
  let deviceCode: string;
  let userCode: string;
  let accessToken: string;
  const originalKey = getConfig().steamApiKey;

  const post = (path: string, body: Record<string, string>, authenticated = false) =>
    request("/auth/" + path, {
      method: "POST",
      headers: {
        "Content-Type":
          authenticated || path === "device/token"
            ? "application/json"
            : "application/x-www-form-urlencoded",
        ...(authenticated && { cookie, origin }),
      },
      body:
        authenticated || path === "device/token" ? JSON.stringify(body) : new URLSearchParams(body),
    });

  const redeem = (path = "busybar/token") =>
    post(path, {
      client_id: clientId,
      grant_type: tokenGrant,
      device_code: deviceCode,
    });

  beforeAll(async () => {
    getConfig().steamApiKey = fixtureKey;
    const { runMigrations } = await import("@playdamnit/db/migrate");
    await runMigrations(url!);
    pg = new Client(url);
    await pg.connect();
    await pg.query('delete from "user" where email = $1', [email]);
    const { auth } = await import("@/lib/auth");
    const { busybarRoutes } = await import("@/routes/busybar");
    const server = new Elysia().group("/api", (api) =>
      api.all("/auth/*", (context) => auth.handler(context.request)).use(busybarRoutes),
    );
    request = async (path, init) => server.handle(new Request(origin + "/api" + path, init));
    const body = { email, password: "test-password-123", name: "Busy Bar Test" };
    await auth.api.signUpEmail({ body });
    await pg.query('update "user" set steam_id = $1, email_verified = true where email = $2', [
      steamId,
      email,
    ]);
    const login = await auth.api.signInEmail({ body, asResponse: true });
    cookie = login.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
  });

  afterAll(async () => {
    getConfig().steamApiKey = originalKey;
    await pg?.query('delete from "user" where email = $1', [email]);
    await pg?.end();
  });

  test("requires explicit approval and prevents redeeming a device code for a website session", async () => {
    const forged = await post("device/code", {
      client_id: clientId,
      scope: "busybar:read",
      user_id: "someone-else",
    });
    expect(forged.status).toBe(400);
    const response = await post("device/code", { client_id: clientId, scope: "busybar:read" });
    expect(response.status).toBe(200);
    const grant = z
      .object({
        device_code: z.string(),
        user_code: z.string(),
        verification_uri: z.string(),
        verification_uri_complete: z.string(),
      })
      .parse(await response.json());
    const verifyUrl = new URL(grant.verification_uri_complete);
    expect(grant.verification_uri).toBe(origin + "/busybar");
    expect(verifyUrl.pathname).toBe("/busybar");
    expect(verifyUrl.searchParams.get("user_code")).toBe(grant.user_code);
    ({ device_code: deviceCode, user_code: userCode } = grant);
    const pending = await redeem();
    expect({ status: pending.status, body: await pending.json() }).toMatchObject({
      status: 400,
      body: { error: "authorization_pending" },
    });

    const anonymousApproval = await request("/auth/device/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userCode }),
    });
    expect(anonymousApproval.status).toBe(401);
    const verification = await request("/auth/device?user_code=" + userCode, {
      headers: { cookie, origin },
    });
    expect(await verification.json()).toMatchObject({ status: "pending", client_id: clientId });
    const approved = await post("device/approve", { userCode }, true);
    expect(approved.status).toBe(200);
    expect((await redeem("device/token")).status).toBe(400);

    await pg.query("update device_code set last_polled_at = null where device_code = $1", [
      deviceCode,
    ]);
    const result = await redeem();
    expect(result.status).toBe(200);
    expect(result.headers.get("set-cookie")).toBeNull();
    const token = z
      .object({ scope: z.string(), access_token: z.string() })
      .parse(await result.json());
    expect(token.scope).toBe("busybar:read");
    accessToken = token.access_token;
    expect((await redeem()).status).toBe(400);
    expect(
      (await request("/me/busybar", { headers: { authorization: "Bearer " + accessToken } }))
        .status,
    ).toBe(401);
  });

  test("uses the linked SteamID and server key, and revokes bar access without revoking the browser", async () => {
    const { BusybarService } = await import("@/modules/busybar/service");
    const { BusybarSteamSales } = await import("@/modules/busybar/sales");
    const profile = spyOn(BusybarService, "steamProfile").mockResolvedValue({ avatar: null });
    const card = spyOn(BusybarSteamSales, "card").mockResolvedValue({ appId: 1200, lines: [] });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      expect(
        (
          await request("/busybar/steam/profile?steamid=" + steamId, {
            headers: { "X-Steam-Key": "caller-key" },
          })
        ).status,
      ).toBe(404);
      expect(
        (await request("/busybar/profile", { headers: { "X-Steam-Key": "caller-key" } })).status,
      ).toBe(401);
      const response = await request("/busybar/profile?steamid=76561198000000004", { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(profile.mock.calls[0]).toEqual([fixtureKey, steamId]);
      const selected = await request("/busybar/sales/card?appid=1200", { headers });
      expect(selected.status).toBe(200);
      expect(card.mock.calls[0]?.slice(0, 3)).toEqual([fixtureKey, steamId, 1200]);
      const revoked = await request("/me/busybar", {
        method: "DELETE",
        headers: { cookie, origin },
      });
      expect(revoked.status).toBe(204);
      expect((await request("/busybar/profile", { headers })).status).toBe(401);
      expect((await request("/me/busybar", { headers: { cookie, origin } })).status).toBe(200);
    } finally {
      profile.mockRestore();
      card.mockRestore();
    }
  });

  test("pairs a verified Steam identity without a Playdamnit user and lets the same Steam account manage it later", async () => {
    const directSteamId = "76561198000000004";
    const response = await post("device/code", { client_id: clientId, scope: "busybar:read" });
    expect(response.status).toBe(200);
    ({ device_code: deviceCode, user_code: userCode } = z
      .object({ device_code: z.string(), user_code: z.string() })
      .parse(await response.json()));
    const start = await request("/busybar/pair/steam?code=" + userCode);
    expect(start.status).toBe(302);
    const redirect = new URL(start.headers.get("location")!);
    expect(redirect.origin).toBe("https://steamcommunity.com");
    const browserCookie = start.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    expect(browserCookie).toContain("busybar_steam_pair=");
    const callback = new URL(redirect.searchParams.get("openid.return_to")!);
    const identity = "https://steamcommunity.com/openid/id/" + directSteamId;
    callback.searchParams.set("openid.return_to", callback.toString());
    callback.searchParams.set("openid.op_endpoint", "https://steamcommunity.com/openid/login");
    callback.searchParams.set("openid.mode", "id_res");
    callback.searchParams.set("openid.identity", identity);
    callback.searchParams.set("openid.claimed_id", identity);
    callback.searchParams.set("openid.response_nonce", "fixture-once");
    callback.searchParams.set(
      "openid.signed",
      "return_to,op_endpoint,claimed_id,identity,response_nonce",
    );
    const path = callback.pathname.slice("/api".length) + callback.search;

    const fixtureFetch = Object.assign(
      async (input: string | Request | URL, init?: RequestInit) => {
        expect(String(input)).toBe("https://steamcommunity.com/openid/login");
        const body = new URLSearchParams(String(init?.body));
        expect(body.get("openid.mode")).toBe("check_authentication");
        expect(body.get("openid.claimed_id")).toBe(identity);
        return new Response("is_valid:true");
      },
      globalThis.fetch,
    );
    const check = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
    try {
      const wrongBrowser = await request(path, { headers: { cookie: "busybar_steam_pair=other" } });
      expect(wrongBrowser.headers.get("location")).toContain("pairing=failed");
      const wrongReturn = new URL(callback);
      wrongReturn.searchParams.set("openid.return_to", origin + callback.pathname);
      const mismatch = await request(
        wrongReturn.pathname.slice("/api".length) + wrongReturn.search,
        {
          headers: { cookie: browserCookie },
        },
      );
      expect(mismatch.headers.get("location")).toContain("pairing=failed");
      expect(check).not.toHaveBeenCalled();

      const approved = await request(path, { headers: { cookie: browserCookie } });
      expect(approved.headers.get("location")).toBe(origin + "/busybar?pairing=connected");
      const token = await redeem();
      expect(token.status).toBe(200);
      const { access_token } = z.object({ access_token: z.string() }).parse(await token.json());
      const stored = await pg.query("select user_id from busybar_device where steam_id = $1", [
        directSteamId,
      ]);
      expect(stored.rows).toEqual([{ user_id: null }]);
      const headers = { authorization: "Bearer " + access_token };
      const { busybarSteamId } = await import("@/modules/busybar/device");
      expect(await busybarSteamId(headers.authorization)).toBe(directSteamId);
      expect((await request("/me/busybar", { headers })).status).toBe(401);

      const accountHeaders = { cookie, origin };
      expect((await request("/me/devices", { headers })).status).toBe(401);
      const otherDevices = await request("/me/devices", { headers: accountHeaders });
      expect(await otherDevices.json()).toEqual({ steamLinked: true, devices: [] });

      // An account linked to a different Steam ID cannot disconnect this bar.
      expect(
        (await request("/me/busybar", { method: "DELETE", headers: { cookie, origin } })).status,
      ).toBe(204);
      expect(await busybarSteamId(headers.authorization)).toBe(directSteamId);
      // The site's existing Steam Connect stores the verified ID on the account.
      await pg.query('update "user" set steam_id = $1 where email = $2', [directSteamId, email]);
      await pg.query(
        "insert into busybar_device (token_hash, steam_id, expires_at) values ('fixture-expired', $1, now() - interval '1 day')",
        [directSteamId],
      );
      const devices = await request("/me/devices", { headers: accountHeaders });
      expect(devices.headers.get("cache-control")).toBe("private, no-store");
      expect(await devices.json()).toEqual({
        steamLinked: true,
        devices: [{ id: expect.any(String), kind: "busy-bar", pairedAt: expect.any(String) }],
      });
      expect(
        (await request("/me/busybar", { method: "DELETE", headers: { cookie, origin } })).status,
      ).toBe(204);
      expect(await busybarSteamId(headers.authorization)).toBeNull();
      expect((await redeem()).status).toBe(400);
    } finally {
      check.mockRestore();
      await pg.query("delete from busybar_device where steam_id = $1", [directSteamId]);
    }
  });
});
