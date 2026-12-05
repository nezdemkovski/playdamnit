import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import {
  deviceAuthorization,
  redeemDeviceCode,
  type DeviceAuthorizationGrant,
} from "better-auth/plugins/device-authorization";
import { z } from "zod";
import {
  BUSYBAR_CLIENT,
  BUSYBAR_SCOPE,
  clearExpiredBusybarGrants,
  issueBusybarToken,
  linkedSteamId,
} from "@/modules/busybar/device";

const deny = () => new APIError("BAD_REQUEST", { error: "access_denied" });
const invalidGrant = () => new APIError("BAD_REQUEST", { error: "invalid_grant" });

export const busybarDeviceAuthorization = () =>
  deviceAuthorization<DeviceAuthorizationGrant>({
    verificationUri: "/device",
    userCodeLength: 8,
    expiresIn: "10m",
    validateClient: (id) => id === BUSYBAR_CLIENT,
    onDeviceAuthRequest: clearExpiredBusybarGrants,
    grant: {
      requestSchemaFields: {},
      deviceCodeSchemaFields: {},
      authorizeRequest: ({ request }) => {
        if (request.client_id !== BUSYBAR_CLIENT) {
          throw new APIError("BAD_REQUEST", { error: "invalid_client" });
        }
        if (request.user_id !== undefined || request.scope !== BUSYBAR_SCOPE) {
          throw new APIError("BAD_REQUEST", { error: "invalid_request" });
        }
        return { clientId: BUSYBAR_CLIENT, deviceCodeFields: {} };
      },
      assertSessionRedemption: () => {
        throw invalidGrant();
      },
      getVerificationContext: () => undefined,
    },
  });

// The standard flow redeems a code for a device credential that only the BUSY Bar routes accept.
export const busybarTokenGrant = () =>
  ({
    id: "busybar-token-grant",
    endpoints: {
      busybarToken: createAuthEndpoint(
        "/busybar/token",
        {
          method: "POST",
          error: z.object({ error: z.string(), error_description: z.string().optional() }),
          metadata: {
            noStore: true,
            allowedMediaTypes: ["application/json", "application/x-www-form-urlencoded"],
          },
          body: z.object({
            grant_type: z.literal("urn:ietf:params:oauth:grant-type:device_code"),
            client_id: z.literal(BUSYBAR_CLIENT),
            device_code: z.string().min(1).max(191),
          }),
        },
        async (ctx) => {
          const { claimedDeviceCode, redemptionContext } = await redeemDeviceCode({
            ctx,
            deviceCode: ctx.body.device_code,
            authorizeRedemption: (code) => {
              if (code.clientId !== BUSYBAR_CLIENT || code.scope !== BUSYBAR_SCOPE) {
                throw invalidGrant();
              }
              return {
                ownershipWhere: { field: "clientId", value: BUSYBAR_CLIENT },
                context: null,
              };
            },
            prepareRedemption: async (code) => {
              const steamId = code.userId && (await linkedSteamId(code.userId));
              if (!steamId) throw deny();
              return steamId;
            },
          });
          ctx.setHeader("Cache-Control", "no-store");
          ctx.setHeader("Pragma", "no-cache");
          return ctx.json({
            ...(await issueBusybarToken(claimedDeviceCode.userId, redemptionContext)),
            token_type: "Bearer",
            scope: BUSYBAR_SCOPE,
          });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
