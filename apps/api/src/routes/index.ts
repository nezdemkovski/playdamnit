import { productRoutes } from "./product";
import { moderationRoutes } from "./moderation";
import { Elysia } from "elysia";

import { meRoutes } from "./me";
import { getMeNow } from "./me/now";
import { recommendationRoutes } from "./me/recommendations";
import { tasteRoutes } from "./me/taste";
import { signInRoutes } from "./me/signIn";
import { steamImportRoutes } from "./me/steam";
import { getSteamActivity } from "./user/[username]/steam-activity";
import { getUserActivity } from "./user/[username]/activity";

import { getUser } from "./user/[username]/GET";
import { userSocialRoutes } from "./user/[username]/social";
import { getUsers } from "./users/GET";
import { getUsernameCheck } from "./users/username-check/GET";

import { getCatalogLookups } from "./catalog/GET";
import { getHome } from "./home/GET";
import { getGames } from "./games/GET";
import { getGameById } from "./games/[id]/GET";
import { getGameReviews } from "./games/[id]/reviews/GET";
import { gameLikeRoutes } from "./games/[id]/like";
import { getGameListMembership } from "./games/[id]/lists/GET";
import { getGamesSearch } from "./games/search/GET";
import { getGameReleaseDays } from "./games/release-days/GET";
import { getGameShowcase } from "./games/showcase/GET";
import { getUserGames } from "./user/[username]/games/GET";
import { getUserGamesIndex } from "./user/[username]/games/index/GET";
import { getUserGamesTiers } from "./user/[username]/games/tiers/GET";
import { getUserOverview } from "./user/[username]/overview/GET";
import { getUserGame } from "./user/[username]/games/[id]/GET";
import { postUserGame } from "./user/[username]/games/POST";
import { deleteUserGame } from "./user/[username]/games/[id]/DELETE";
import { patchUserGame } from "./user/[username]/games/[id]/PATCH";
import { playthroughRoutes } from "./user/[username]/games/[id]/playthroughs";
import { exportUserGames } from "./user/[username]/games/export";
import { importUserGames } from "./user/[username]/games/import";

import { reviewRoutes } from "./reviews";
import { listRoutes } from "./lists";

import { postIgdbWebhook } from "./webhooks/igdb/POST";

import { getBusybarSteamProfile } from "./busybar/steam/profile/GET";
import { getBusybarSteamFriends } from "./busybar/steam/friends/GET";
import { getBusybarSteamNow } from "./busybar/steam/now/GET";
import { getBusybarSteamSales } from "./busybar/steam/sales/GET";

export const routes = new Elysia()
  .use(productRoutes)
  .use(meRoutes)
  .use(getMeNow)
  .use(steamImportRoutes)
  .use(recommendationRoutes)
  .use(tasteRoutes)
  .use(signInRoutes)
  .use(getSteamActivity)
  .use(getUserActivity)

  .use(getUser)
  .use(userSocialRoutes)
  .use(getUsers)
  .use(getUsernameCheck)

  .use(getCatalogLookups)
  .use(getHome)
  .use(getGames)
  .use(getGamesSearch)
  .use(getGameReleaseDays)
  .use(getGameShowcase)
  .use(getGameById)
  .use(getGameReviews)
  .use(gameLikeRoutes)
  .use(getGameListMembership)

  .use(getUserGames)
  .use(getUserGamesIndex)
  .use(getUserGamesTiers)
  .use(getUserOverview)
  .use(getUserGame)
  .use(postUserGame)
  .use(patchUserGame)
  .use(deleteUserGame)
  .use(playthroughRoutes)
  .use(exportUserGames)
  .use(importUserGames)

  .use(moderationRoutes)
  .use(reviewRoutes)
  .use(listRoutes)

  .use(postIgdbWebhook)

  .use(getBusybarSteamProfile)
  .use(getBusybarSteamFriends)
  .use(getBusybarSteamNow)
  .use(getBusybarSteamSales);
