import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { busybarDevice, deviceCode, user } from "@playdamnit/db/schema";
import { db } from "@/db/postgres";

export const BUSYBAR_CLIENT = "playdamnit-busybar";
export const BUSYBAR_SCOPE = "busybar:read";
const TOKEN_LIFETIME_SECONDS = 90 * 24 * 60 * 60;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function linkedSteamId(userId: string): Promise<string | null> {
  const account = await db
    .select({ steamId: user.steamId, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId))
    .then(([row]) => row);
  if (!account || (account.banned && (!account.banExpires || account.banExpires > new Date()))) {
    return null;
  }
  return account.steamId;
}

export async function issueBusybarToken(userId: string, steamId: string) {
  const token = "pdb_" + randomBytes(32).toString("base64url");
  await db.insert(busybarDevice).values({
    tokenHash: hash(token),
    userId,
    steamId,
    expiresAt: new Date(Date.now() + TOKEN_LIFETIME_SECONDS * 1000),
  });
  return { access_token: token, expires_in: TOKEN_LIFETIME_SECONDS };
}

export async function busybarSteamId(authorization: string | null): Promise<string | null> {
  const token = /^Bearer (pdb_[A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const device = await db
    .select({ userId: busybarDevice.userId, steamId: busybarDevice.steamId })
    .from(busybarDevice)
    .where(and(eq(busybarDevice.tokenHash, hash(token)), gt(busybarDevice.expiresAt, new Date())))
    .then(([row]) => row);
  if (!device || (await linkedSteamId(device.userId)) !== device.steamId) return null;
  return device.steamId;
}

export async function revokeBusybarDevices(userId: string) {
  await db.delete(busybarDevice).where(eq(busybarDevice.userId, userId));
  await db.delete(deviceCode).where(eq(deviceCode.userId, userId));
}

export async function clearExpiredBusybarGrants() {
  const now = new Date();
  await Promise.all([
    db.delete(deviceCode).where(lt(deviceCode.expiresAt, now)),
    db.delete(busybarDevice).where(lt(busybarDevice.expiresAt, now)),
  ]);
}
