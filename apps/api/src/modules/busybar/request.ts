import { t } from "elysia";

import { BadRequestError } from "@/utils/errors";
import { HttpHeader } from "@/utils/enums";

export const STEAM_ID = /^\d{17}$/;
const STEAM_KEY = /^[0-9A-Fa-f]{32}$/;

/** The query every busybar Steam route takes */
export const steamIdQuery = { steamid: t.String({ pattern: STEAM_ID.source }) };

/**
 * The caller's Steam Web API key from X-Steam-Key. Checked by hand, not by a schema: a schema error would echo
 * the value, and the value is a secret.
 */
export const steamKeyOf = (request: Request): string => {
  const apiKey = (request.headers.get(HttpHeader.SteamKey) ?? "").trim();
  if (!STEAM_KEY.test(apiKey)) throw new BadRequestError("A Steam Web API key is required");
  return apiKey;
};
