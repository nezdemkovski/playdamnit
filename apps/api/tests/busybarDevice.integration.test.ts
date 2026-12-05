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
    ({ device_code: deviceCode, user_code: userCode } = z
      .object({ device_code: z.string(), user_code: z.string() })
      .parse(await response.json()));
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
});
