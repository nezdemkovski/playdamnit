ALTER TABLE "device_code" ADD COLUMN "steam_id" text;--> statement-breakpoint
ALTER TABLE "busybar_device" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "busybar_device_steam_id_idx" ON "busybar_device" ("steam_id");--> statement-breakpoint
CREATE INDEX "device_code_steam_id_idx" ON "device_code" ("steam_id");