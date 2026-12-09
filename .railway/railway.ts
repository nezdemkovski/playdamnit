import { bucket, defineRailway, image, preserve, project, service, volume } from "railway/iac";

const region = "europe-west4-drams3a";
const replicas = { [region]: 1 };
const origin = "http://localhost:3000";
const upstream = "api.railway.internal:3030";
const followTag = { autoUpdates: { type: "patch", tagMode: "sha" } } as const;

// The web bundle calls its own origin; route API requests through the private network.
const webStart = `/bin/sh -ec 'cat > /tmp/playdamnit-nginx.conf <<"NGINX"
worker_processes 1;
pid /tmp/nginx.pid;
error_log /dev/stderr;
events {}
http {
  include /etc/nginx/mime.types;
  access_log /dev/stdout;
  client_body_temp_path /tmp/client_temp;
  proxy_temp_path /tmp/proxy_temp;
  fastcgi_temp_path /tmp/fastcgi_temp;
  uwsgi_temp_path /tmp/uwsgi_temp;
  scgi_temp_path /tmp/scgi_temp;
  upstream playdamnit_api {
    zone playdamnit_api 64k;
    resolver [fd12::10] valid=5s ipv6=off;
    server ${upstream} resolve;
  }
  server {
    listen 3000;
    root /usr/share/nginx/html;
    location /api/ {
      proxy_pass http://playdamnit_api;
      proxy_set_header Host $http_host;
    }
    location /assets/ {
      add_header Cache-Control "public, max-age=31536000, immutable";
      try_files $uri =404;
    }
    location / {
      try_files $uri $uri/ /index.html;
    }
  }
}
NGINX
exec nginx -c /tmp/playdamnit-nginx.conf -g "daemon off;"'`;

export default defineRailway((ctx) => {
  // Keep the PostgreSQL 19 dataset as a read-only rollback copy.
  const data = volume("postgres-data", { region, sizeMB: 30_720 });
  const postgres = service("postgres", {
    source: image("postgres:19.0-trixie"),
    replicas,
    volumeMounts: { "/var/lib/postgresql": data },
    env: {
      POSTGRES_DB: "playdamnit",
      POSTGRES_USER: "playdamnit",
      POSTGRES_PASSWORD: ctx.shared.PILOT_POSTGRES_PASSWORD,
      POSTGRES_INITDB_ARGS: "--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8",
    },
  });

  const data18 = volume("postgres18-data", { region, sizeMB: 30_720 });
  const postgres18Pitr = bucket("Postgres-PITR", { region: "ams" });
  const postgres18 = service("postgres18", {
    source: image("ghcr.io/railwayapp-templates/postgres-ssl:18"),
    replicas,
    volumeMounts: { "/var/lib/postgresql/data": data18 },
    env: {
      PGDATA: "/var/lib/postgresql/data/pgdata",
      PGUSER: "playdamnit",
      POSTGRES_DB: "playdamnit",
      POSTGRES_USER: "playdamnit",
      POSTGRES_PASSWORD: ctx.shared.PILOT_POSTGRES_PASSWORD,
      POSTGRES_INITDB_ARGS: "--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8",
      // Railway provisions these connection and archive variables for PITR.
      DATABASE_URL: preserve(),
      PGDATABASE: preserve(),
      PGHOST: preserve(),
      PGPASSWORD: preserve(),
      PGPORT: preserve(),
      RAILWAY_DEPLOYMENT_DRAINING_SECONDS: preserve(),
      SSL_CERT_DAYS: preserve(),
      WAL_ARCHIVE_BUCKET: preserve(),
      WAL_ARCHIVE_ENDPOINT: preserve(),
      WAL_ARCHIVE_KEY: preserve(),
      WAL_ARCHIVE_PATH: preserve(),
      WAL_ARCHIVE_REGION: preserve(),
      WAL_ARCHIVE_SECRET: preserve(),
    },
  });

  // Both applications use the same URL-safe Postgres password as the homelab.
  const postgresUrl =
    "postgresql://playdamnit:${{shared.PILOT_POSTGRES_PASSWORD}}@postgres18.railway.internal:5432/playdamnit";

  const api = service("api", {
    source: image("ghcr.io/nezdemkovski/playdamnit-api:latest", followTag),
    replicas,
    healthcheck: "/health",
    env: {
      NODE_ENV: "production",
      PORT: "3030",
      POSTGRES_URL: postgresUrl,
      BETTER_AUTH_SECRET: ctx.shared.BETTER_AUTH_SECRET,
      RESEND_API_KEY: ctx.shared.RESEND_API_KEY,
      LINEAR_API_KEY: ctx.shared.LINEAR_API_KEY,
      STEAM_API_KEY: ctx.shared.STEAM_API_KEY,
      SENTRY_DSN: ctx.shared.SENTRY_DSN_API,
      IGDB_WEBHOOK_SECRET: ctx.shared.IGDB_WEBHOOK_SECRET,
      BETTER_AUTH_URL: origin,
      TRUSTED_ORIGINS: origin,
    },
  });

  const web = service("web", {
    source: image("ghcr.io/nezdemkovski/playdamnit-web:latest", followTag),
    start: webStart,
    replicas,
    healthcheck: "/",
    env: {
      PORT: "3000",
    },
  });

  const librarian = service("librarian", {
    deploy: { startCommand: null },
    source: image("ghcr.io/nezdemkovski/playdamnit-librarian:latest", followTag),
    replicas,
    env: {
      NODE_ENV: "production",
      POSTGRES_URL: postgresUrl,
      TWITCH_CLIENT_ID: ctx.shared.PILOT_TWITCH_CLIENT_ID,
      TWITCH_CLIENT_SECRET: ctx.shared.PILOT_TWITCH_CLIENT_SECRET,
      SENTRY_DSN: ctx.shared.SENTRY_DSN_LIBRARIAN,
      IGDB_WEBHOOK_SECRET: ctx.shared.IGDB_WEBHOOK_SECRET,
    },
  });

  // Keep the entire environment private while it contains the database copy.
  return project("playdamnit", {
    resources: [data, postgres, data18, postgres18, postgres18Pitr, api, web, librarian],
  });
});
