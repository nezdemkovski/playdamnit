import { t } from "elysia";

import { BadRequestError } from "@/utils/errors";
import { HttpHeader } from "@/utils/enums";

const STEAM_KEY = /^[0-9A-Fa-f]{32}$/;

/**
 * The query every busybar Steam route takes: the profile as the person typed it in the app's settings, a
 * SteamID64, the profile's link or its custom name; steamIdOf turns it into a SteamID64
 */
export const steamIdQuery = { steamid: t.String({ minLength: 1, maxLength: 200 }) };

/**
 * The caller's Steam Web API key from X-Steam-Key. Checked by hand, not by a schema: a schema error would echo
 * the value, and the value is a secret.
 */
export const steamKeyOf = (request: Request): string => {
  const apiKey = (request.headers.get(HttpHeader.SteamKey) ?? "").trim();
  if (!STEAM_KEY.test(apiKey)) throw new BadRequestError("A Steam Web API key is required");
  return apiKey;
};
