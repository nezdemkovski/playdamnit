import { BadRequestError, NotFoundError } from "@/utils/errors";
import { memo, steamGet } from "@/modules/busybar/service";

// Which Steam profile the bar asks about, as its owner typed it in the app's settings: the 17-digit SteamID64,
// the profile's link, or the custom name from that link (steamcommunity.com/id/<name>). People know their
// profile link; few know the number. Only the custom name needs Steam, and its answer is kept for a day.

const STEAM_ID = /^\d{17}$/;
/** What Steam allows in a custom profile URL */
const CUSTOM_NAME = /^[A-Za-z0-9_-]{2,32}$/;
const NAME_TTL_MS = 24 * 60 * 60_000;

/** What the person typed, read as a SteamID64 or a custom name; null when it is neither */
export const parseProfile = (
  typed: string,
): { steamId: string } | { customName: string } | null => {
  const text = typed.trim();
  if (STEAM_ID.test(text)) return { steamId: text };
  const link = text.match(/steamcommunity\.com\/(profiles|id)\/([^/?#\s]+)/i);
  if (link) {
    const [, kind, value] = link;
    if (kind.toLowerCase() === "profiles") return STEAM_ID.test(value) ? { steamId: value } : null;
    return CUSTOM_NAME.test(value) ? { customName: value } : null;
  }
  return CUSTOM_NAME.test(text) ? { customName: text } : null;
};

// Custom names are public and the same for every key: one lookup serves every bar asking for that profile
const nameMemo = memo<string>(() => NAME_TTL_MS);

/** The SteamID64 of what the person typed; a 400 when it cannot be a profile, a 404 when Steam knows no such name */
export const steamIdOf = async (apiKey: string, typed: string): Promise<string> => {
  const parsed = parseProfile(typed);
  if (!parsed) {
    throw new BadRequestError("Enter your Steam profile link, its custom name or your SteamID64");
  }
  if ("steamId" in parsed) return parsed.steamId;
  const name = parsed.customName.toLowerCase();
  return nameMemo(name, async () => {
    const answer = await steamGet<{ response?: { success?: number; steamid?: string } }>(
      apiKey,
      "/ISteamUser/ResolveVanityURL/v1/",
      { vanityurl: name },
    );
    const steamId = answer.response?.success === 1 ? answer.response.steamid : undefined;
    if (!steamId || !STEAM_ID.test(steamId)) throw new NotFoundError("No such Steam profile");
    return steamId;
  });
};
