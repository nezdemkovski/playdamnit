import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SteamLogo } from "@/components/steam/steam-logo";
import { getConfig } from "@/config";
import { useSession } from "@/hooks/auth";

enum PairingResult {
  Connected = "connected",
  Failed = "failed",
  InvalidCode = "invalid-code",
}

export const Route = createFileRoute("/busybar")({
  validateSearch: ({ pairing }: Record<string, unknown>) => ({
    pairing: Object.values(PairingResult).find((result) => result === pairing),
  }),
  component: DevicePage,
});

function DevicePage() {
  const { t } = useTranslation();
  const { pairing } = Route.useSearch();
  const { user } = useSession();
  const [code, setCode] = useState("");
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, "");

  return (
    <main className="mx-auto max-w-md px-4 py-10">
      <section className="panel space-y-4 p-6">
        <h1 className="text-xl font-semibold">{t("device.title")}</h1>
        {pairing === PairingResult.Connected ? (
          <p role="status">{t("device.approved")}</p>
        ) : (
          <>
            {pairing && (
              <p role="alert">
                {t(
                  pairing === PairingResult.InvalidCode
                    ? "device.invalidCode"
                    : "device.steamFailed",
                )}
              </p>
            )}
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (normalized.length !== 8) return;
                const url = new URL("/api/busybar/pair/steam", getConfig().apiUrl);
                url.searchParams.set("code", normalized);
                window.location.assign(url);
              }}
            >
              <p>{t("device.steamInstructions")}</p>
              <Label htmlFor="busybar-code">{t("device.code")}</Label>
              <Input
                id="busybar-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                maxLength={9}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
              <Button disabled={normalized.length !== 8} type="submit">
                <SteamLogo /> {t("device.signInSteam")}
              </Button>
            </form>
          </>
        )}
        {user && <ManageBars key={user.id} userId={user.id} />}
      </section>
    </main>
  );
}

function ManageBars({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = getConfig().backendUrl + "/me/busybar";
  const steam = useQuery({
    queryKey: ["busybarSteamLink", userId],
    queryFn: async () => {
      const result = await fetch(endpoint, { credentials: "include" });
      if (!result.ok) throw new Error(t("device.requestFailed"));
      return (await result.json()) as { steamLinked: boolean };
    },
  });

  if (!steam.data?.steamLinked) return null;

  async function disconnect() {
    setBusy(true);
    try {
      const result = await fetch(endpoint, { method: "DELETE", credentials: "include" });
      setMessage(t(result.ok ? "device.disconnected" : "device.requestFailed"));
    } catch {
      setMessage(t("device.requestFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 border-t border-white/10 pt-4">
      <Button disabled={busy} variant="outline" onClick={() => void disconnect()}>
        {t("device.disconnect")}
      </Button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
