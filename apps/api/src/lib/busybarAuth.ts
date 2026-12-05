import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import {
  deviceAuthorization,
  type DeviceAuthorizationGrant,
} from "better-auth/plugins/device-authorization";
import { z } from "zod";
import {
  BUSYBAR_CLIENT,
  BUSYBAR_PAGE,
  BUSYBAR_SCOPE,
  clearExpiredBusybarGrants,
  redeemBusybarGrant,
} from "@/modules/busybar/device";

const invalidGrant = () => new APIError("BAD_REQUEST", { error: "invalid_grant" });

export const busybarDeviceAuthorization = () =>
  deviceAuthorization<DeviceAuthorizationGrant>({
    verificationUri: BUSYBAR_PAGE,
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
          const result = await redeemBusybarGrant(ctx.body.device_code);
          if (result.error) throw new APIError("BAD_REQUEST", { error: result.error });
          ctx.setHeader("Cache-Control", "no-store");
          ctx.setHeader("Pragma", "no-cache");
          return ctx.json({
            ...result,
            token_type: "Bearer",
            scope: BUSYBAR_SCOPE,
          });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
