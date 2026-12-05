import { Link } from "@tanstack/react-router";
import { useGetApiMeDevices } from "@playdamnit/api-client";
import { PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SteamConnectButton } from "@/components/steam/steam-connect";
import { useSteamReturn } from "@/components/steam/use-steam-return";
import { Button } from "@/components/ui/button";
import { shortDate } from "@/lib/format";

function BusyBarLogo() {
  return (
    <img
      src="/devices/busy-bar.png"
      alt=""
      title="BUSY logo © Flipper FZCO · CC BY-SA 4.0"
      width={100}
      height={100}
      className="size-14 shrink-0 rounded-xl"
    />
  );
}

export function DeviceSettings({ username }: { username: string }) {
  const { t } = useTranslation();
  useSteamReturn(username);
  const { data, isPending, isError, refetch } = useGetApiMeDevices();

  return (
    <section aria-label={t("settings.tabs.devices")} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{t("settings.tabs.devices")}</h2>
        <Button asChild size="sm">
          <Link to="/busybar" search={{ pairing: undefined }}>
            <PlusIcon /> {t("settings.devices.connect")}
          </Link>
        </Button>
      </div>
      {isPending ? (
        <p role="status" className="text-sm text-dimmed">
          {t("settings.devices.loading")}
        </p>
      ) : isError ? (
        <div className="panel flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <p role="alert" className="text-sm">
            {t("settings.devices.error")}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            {t("settings.devices.retry")}
          </Button>
        </div>
      ) : !data.steamLinked || data.devices.length === 0 ? (
        <div className="panel flex flex-wrap items-center gap-4 px-5 py-6">
          <BusyBarLogo />
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold">{t("settings.devices.empty")}</h3>
            <p className="mt-0.5 text-sm text-dimmed">
              {t(data.steamLinked ? "settings.devices.emptyHint" : "settings.devices.linkSteam")}
            </p>
          </div>
          {!data.steamLinked && <SteamConnectButton size="sm" />}
        </div>
      ) : (
        <ul className="panel divide-y divide-white/10">
          {data.devices.map((device) => (
            <li key={device.id} className="flex items-center gap-4 p-4 sm:px-5">
              <BusyBarLogo />
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold">BUSY Bar</h3>
                <time
                  dateTime={device.pairedAt}
                  aria-label={t("settings.devices.pairedOn", { date: shortDate(device.pairedAt) })}
                  className="mt-0.5 block text-sm text-dimmed"
                >
                  {shortDate(device.pairedAt)}
                </time>
              </div>
              <span className="flex items-center gap-2 text-sm text-dimmed">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-400" />
                {t("settings.devices.paired")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
