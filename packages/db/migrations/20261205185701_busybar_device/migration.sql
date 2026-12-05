CREATE TABLE "busybar_device" (
	"token_hash" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"steam_id" text NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_code" (
	"id" text PRIMARY KEY,
	"device_code" text NOT NULL UNIQUE,
	"user_code" text NOT NULL UNIQUE,
	"user_id" text,
	"expires_at" timestamp NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp,
	"polling_interval" integer,
	"client_id" text,
	"scope" text
);
--> statement-breakpoint
CREATE INDEX "busybar_device_user_id_idx" ON "busybar_device" ("user_id");--> statement-breakpoint
CREATE INDEX "busybar_device_expires_at_idx" ON "busybar_device" ("expires_at");--> statement-breakpoint
CREATE INDEX "device_code_expires_at_idx" ON "device_code" ("expires_at");--> statement-breakpoint
ALTER TABLE "busybar_device" ADD CONSTRAINT "busybar_device_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;