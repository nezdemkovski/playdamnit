import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AuthForm } from "@/components/auth/auth-form";
import { SteamConnectButton } from "@/components/steam/steam-connect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getConfig } from "@/config";
import { useSession } from "@/hooks/auth";
import { authClient } from "@/lib/authClient";

export const Route = createFileRoute("/device")({ component: DevicePage });

function DevicePage() {
  const { user, isLoading } = useSession();
  if (isLoading) return null;
  if (!user) {
    return (
      <div className="flex justify-center py-10">
        <AuthForm />
      </div>
    );
  }
  return <DeviceForm key={user.id} userId={user.id} />;
}

function DeviceForm({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [review, setReview] = useState(false);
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
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, "");

  async function checkCode() {
    setBusy(true);
    setMessage("");
    try {
      const { data, error } = await authClient.device({ query: { user_code: normalized } });
      if (
        error ||
        data?.status !== "pending" ||
        data.client_id !== "playdamnit-busybar" ||
        data.scope !== "busybar:read"
      ) {
        setMessage(t("device.invalidCode"));
        return;
      }
      setReview(true);
    } catch {
      setMessage(t("device.requestFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function authorize(approved: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const result = approved
        ? await authClient.device.approve({ userCode: normalized })
        : await authClient.device.deny({ userCode: normalized });
      if (result.error) {
        setMessage(t("device.invalidCode"));
        return;
      }
      setCode("");
      setReview(false);
      setMessage(t(approved ? "device.approved" : "device.denied"));
    } catch {
      setMessage(t("device.requestFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      const result = await fetch(endpoint, { method: "DELETE", credentials: "include" });
      setReview(false);
      setCode("");
      setMessage(t(result.ok ? "device.disconnected" : "device.requestFailed"));
    } catch {
      setMessage(t("device.requestFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-md px-4 py-10">
      <section className="panel space-y-4 p-6">
        <h1 className="text-xl font-semibold">{t("device.title")}</h1>
        {steam.isError && <p role="alert">{t("device.requestFailed")}</p>}
        {steam.data?.steamLinked === false && (
          <>
            <p>{t("device.linkSteam")}</p>
            <SteamConnectButton />
          </>
        )}
        {steam.data?.steamLinked &&
          (review ? (
            <div className="space-y-3">
              <p>{t("device.approval", { code: normalized })}</p>
              <div className="flex gap-2">
                <Button disabled={busy} onClick={() => void authorize(true)}>
                  {t("device.approve")}
                </Button>
                <Button disabled={busy} variant="outline" onClick={() => void authorize(false)}>
                  {t("device.deny")}
                </Button>
              </div>
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void checkCode();
              }}
            >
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
              <Button disabled={busy || normalized.length !== 8} type="submit">
                {t("device.continue")}
              </Button>
            </form>
          ))}
        {message && <p role="status">{message}</p>}
        {!review && (
          <Button disabled={busy} variant="outline" onClick={() => void disconnect()}>
            {t("device.disconnect")}
          </Button>
        )}
      </section>
    </main>
  );
}
