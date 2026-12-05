import { PairedDeviceKind, useGetApiMeDevices } from "@playdamnit/api-client";
import { ChevronRightIcon, MonitorIcon, PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SteamConnectButton } from "@/components/steam/steam-connect";
import { useSteamReturn } from "@/components/steam/use-steam-return";
import { Button } from "@/components/ui/button";
import { shortDate } from "@/lib/format";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const deviceTypes = {
  [PairedDeviceKind.BusyBar]: {
    name: "BUSY Bar",
    icon: "/devices/busy-bar.png",
    credit: "BUSY logo © Flipper FZCO · CC BY-SA 4.0",
    setupPath: "/busybar",
    setupLabel: "settings.devices.steamSetup",
  },
} as const;

type DeviceType = (typeof deviceTypes)[PairedDeviceKind];

function DeviceLogo({ type }: { type: DeviceType }) {
  return (
    <img
      src={type.icon}
      alt=""
      aria-hidden="true"
      title={type.credit}
      width={100}
      height={100}
      className="size-14 shrink-0 rounded-xl"
    />
  );
}

function AddDevice() {
  const { t } = useTranslation();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> {t("settings.devices.add")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader className="text-left">
          <DialogTitle>{t("settings.devices.add")}</DialogTitle>
          <DialogDescription>{t("settings.devices.choose")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {Object.values(deviceTypes).map((type) => (
            <a
              key={type.setupPath}
              href={type.setupPath}
              className="group flex items-center gap-3 border border-white/10 p-3 transition-colors hover:border-white/25 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <DeviceLogo type={type} />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{type.name}</span>
                <span className="block text-sm text-dimmed">{t(type.setupLabel)}</span>
              </span>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 text-dimmed group-hover:text-foreground"
              />
            </a>
          ))}
        </div>
      </DialogContent>
    </Dialog>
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
        <AddDevice />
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
          <div className="flex size-14 shrink-0 items-center justify-center bg-white/5 text-dimmed">
            <MonitorIcon aria-hidden="true" className="size-6" />
          </div>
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
          {data.devices.map((device) => {
            const type = deviceTypes[device.kind];
            if (!type) return null;
            return (
              <li key={device.id} className="flex items-center gap-4 p-4 sm:px-5">
                <DeviceLogo type={type} />
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold">{type.name}</h3>
                  <time
                    dateTime={device.pairedAt}
                    aria-label={t("settings.devices.pairedOn", {
                      date: shortDate(device.pairedAt),
                    })}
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
            );
          })}
        </ul>
      )}
    </section>
  );
}
