import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, or } from "drizzle-orm";
import { busybarDevice, deviceCode, user } from "@playdamnit/db/schema";
import { db } from "@/db/postgres";

export const BUSYBAR_PAGE = "/busybar";
export const BUSYBAR_CLIENT = "playdamnit-busybar";
export const BUSYBAR_SCOPE = "busybar:read";
const TOKEN_LIFETIME_SECONDS = 90 * 24 * 60 * 60;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

enum PairedDeviceKind {
  BusyBar = "busy-bar",
}

enum DeviceCodeStatus {
  Pending = "pending",
  Approved = "approved",
  Denied = "denied",
}

export enum DeviceGrantError {
  Invalid = "invalid_grant",
  Expired = "expired_token",
  SlowDown = "slow_down",
  Pending = "authorization_pending",
  Denied = "access_denied",
}

export async function linkedSteamId(userId: string, database: Pick<typeof db, "select"> = db) {
  const account = await database
    .select({ steamId: user.steamId, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId))
    .then(([row]) => row);
  if (!account || (account.banned && (!account.banExpires || account.banExpires > new Date()))) {
    return null;
  }
  return account.steamId;
}

const availableSteamGrant = () =>
  and(
    eq(deviceCode.clientId, BUSYBAR_CLIENT),
    eq(deviceCode.scope, BUSYBAR_SCOPE),
    eq(deviceCode.status, DeviceCodeStatus.Pending),
    isNull(deviceCode.userId),
    gt(deviceCode.expiresAt, new Date()),
  );

export async function pendingSteamGrant(userCode: string) {
  const [grant] = await db
    .select({ id: deviceCode.id })
    .from(deviceCode)
    .where(and(eq(deviceCode.userCode, userCode), availableSteamGrant()));
  return grant?.id ?? null;
}

export async function approveSteamGrant(id: string, steamId: string) {
  const [grant] = await db
    .update(deviceCode)
    .set({ steamId, status: DeviceCodeStatus.Approved })
    .where(and(eq(deviceCode.id, id), availableSteamGrant()))
    .returning({ id: deviceCode.id });
  return Boolean(grant);
}

export async function redeemBusybarGrant(secret: string) {
  return db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(deviceCode)
      .where(
        and(
          eq(deviceCode.deviceCode, secret),
          eq(deviceCode.clientId, BUSYBAR_CLIENT),
          eq(deviceCode.scope, BUSYBAR_SCOPE),
        ),
      )
      .for("update");
    if (!grant) return { error: DeviceGrantError.Invalid };
    const now = new Date();
    if (grant.expiresAt <= now || grant.status === DeviceCodeStatus.Denied) {
      await tx.delete(deviceCode).where(eq(deviceCode.id, grant.id));
      return {
        error:
          grant.status === DeviceCodeStatus.Denied
            ? DeviceGrantError.Denied
            : DeviceGrantError.Expired,
      };
    }

    const interval = grant.pollingInterval ?? 5_000;
    const tooSoon = grant.lastPolledAt && now.getTime() - grant.lastPolledAt.getTime() < interval;
    if (tooSoon || grant.status === DeviceCodeStatus.Pending) {
      await tx
        .update(deviceCode)
        .set({ lastPolledAt: now, pollingInterval: tooSoon ? interval + 5_000 : interval })
        .where(eq(deviceCode.id, grant.id));
      return { error: tooSoon ? DeviceGrantError.SlowDown : DeviceGrantError.Pending };
    }

    // A code claimed by the previous web build can still finish using the account it verified.
    const steamId = grant.steamId ?? (grant.userId && (await linkedSteamId(grant.userId, tx)));
    if (grant.status !== DeviceCodeStatus.Approved || !steamId) {
      return { error: DeviceGrantError.Denied };
    }
    const token = "pdb_" + randomBytes(32).toString("base64url");
    await tx.insert(busybarDevice).values({
      tokenHash: hash(token),
      userId: grant.userId,
      steamId,
      expiresAt: new Date(now.getTime() + TOKEN_LIFETIME_SECONDS * 1000),
    });
    await tx.delete(deviceCode).where(eq(deviceCode.id, grant.id));
    return { access_token: token, expires_in: TOKEN_LIFETIME_SECONDS };
  });
}

export async function busybarSteamId(authorization: string | null): Promise<string | null> {
  const token = /^Bearer (pdb_[A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const [device] = await db
    .select({ userId: busybarDevice.userId, steamId: busybarDevice.steamId })
    .from(busybarDevice)
    .where(and(eq(busybarDevice.tokenHash, hash(token)), gt(busybarDevice.expiresAt, new Date())));
  if (!device || (device.userId && (await linkedSteamId(device.userId)) !== device.steamId))
    return null;
  return device.steamId;
}

export async function busybarDevicesFor(userId: string) {
  const steamId = await linkedSteamId(userId);
  if (!steamId) return { steamLinked: false, devices: [] };

  const rows = await db
    .select({
      tokenHash: busybarDevice.tokenHash,
      expiresAt: busybarDevice.expiresAt,
    })
    .from(busybarDevice)
    .where(
      and(
        eq(busybarDevice.steamId, steamId),
        or(isNull(busybarDevice.userId), eq(busybarDevice.userId, userId)),
        gt(busybarDevice.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(busybarDevice.expiresAt), busybarDevice.tokenHash);

  return {
    steamLinked: true,
    devices: rows.map(({ tokenHash, expiresAt }) => ({
      id: hash("busybar-list:" + tokenHash),
      kind: PairedDeviceKind.BusyBar,
      pairedAt: new Date(expiresAt.getTime() - TOKEN_LIFETIME_SECONDS * 1000).toISOString(),
    })),
  };
}

export async function revokeBusybarDevices(userId: string) {
  await db.transaction(async (tx) => {
    const steamId = await linkedSteamId(userId, tx);
    await tx
      .delete(deviceCode)
      .where(
        or(
          eq(deviceCode.userId, userId),
          steamId ? and(isNull(deviceCode.userId), eq(deviceCode.steamId, steamId)) : undefined,
        ),
      );
    await tx
      .delete(busybarDevice)
      .where(
        or(
          eq(busybarDevice.userId, userId),
          steamId
            ? and(isNull(busybarDevice.userId), eq(busybarDevice.steamId, steamId))
            : undefined,
        ),
      );
  });
}

export async function clearExpiredBusybarGrants() {
  const now = new Date();
  await Promise.all([
    db.delete(deviceCode).where(lt(deviceCode.expiresAt, now)),
    db.delete(busybarDevice).where(lt(busybarDevice.expiresAt, now)),
  ]);
}
