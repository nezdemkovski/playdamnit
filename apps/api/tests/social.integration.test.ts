// Integration test for the social layer: follows, reviews and likes, lists, playthroughs,
// list privacy and community stats. Needs a disposable database:
//   TEST_POSTGRES_URL=postgres://user:pass@localhost:5432/playdamnit_test bun test
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "pg";
import { NotificationType, ReactionEmoji, UserGameStatus } from "@playdamnit/db/enums";
import {
  BadgeId,
  ConnectionKind,
  GameSort,
  Grade,
  LibrarySort,
  ReviewSort,
  SteamConnectResult,
  UserSort,
} from "@/utils/enums";

const TEST_URL = process.env.TEST_POSTGRES_URL;

describe.skipIf(!TEST_URL)("social features (integration)", () => {
  let pg: Client;
  let GameService: typeof import("@/modules/game/service").GameService;
  let HomeService: typeof import("@/modules/home/service").HomeService;
  let ReviewService: typeof import("@/modules/review/service").ReviewService;
  let ListService: typeof import("@/modules/list/service").ListService;
  let UserService: typeof import("@/modules/user/service").UserService;
  let UserGameService: typeof import("@/modules/userGame/service").UserGameService;

  const GAME = 930001;
  const OTHER_GAME = 930002;

  beforeAll(async () => {
    const { runMigrations } = await import("@playdamnit/db/migrate");
    await runMigrations(TEST_URL!);
    pg = new Client(TEST_URL);
    await pg.connect();
    await pg.query(`truncate "user", game cascade`);
    await pg.query(
      `insert into platform (id, name, slug) values (6, 'PC', 'win') on conflict do nothing`,
    );
    for (const [id, name] of [
      [GAME, "Social Quest"],
      [OTHER_GAME, "Social Quest II"],
    ] as const) {
      await pg.query(
        `insert into game (id, name, slug, total_rating_count, first_release_date) values ($1, $2, $3, 100, 1600000000)`,
        [id, name, `${name.toLowerCase().replace(/\s+/g, "-")}-${id}`],
      );
      await pg.query(`insert into cover (id, game_id, hash) values ($1, $2, 'co1234')`, [
        id + 1000,
        id,
      ]);
    }
    for (const u of ["alice", "bob", "carol"]) {
      await pg.query(
        `insert into "user" (id, name, email, email_verified, created_at, updated_at, username)
         values ($1, $2, $3, true, now(), now(), $1)`,
        [u, u.toUpperCase(), `${u}@example.com`],
      );
    }
    ({ GameService } = await import("@/modules/game/service"));
    ({ HomeService } = await import("@/modules/home/service"));
    ({ ReviewService } = await import("@/modules/review/service"));
    ({ ListService } = await import("@/modules/list/service"));
    ({ UserService } = await import("@/modules/user/service"));
    ({ UserGameService } = await import("@/modules/userGame/service"));

    await UserGameService.addUserGame("alice", GAME, {
      status: UserGameStatus.Finished,
      rating: 9,
      review: "A **great** game.",
      platformId: 6,
      endedAt: "2025-04-21",
      mastered: true,
      spoilers: true,
    });
    await UserGameService.addUserGame("bob", GAME, {
      status: UserGameStatus.Playing,
      rating: 6,
      platformId: 6,
    });
    await UserGameService.addUserGame("carol", GAME, {
      status: UserGameStatus.WantToPlay,
      rating: 0,
      platformId: 6,
    });
  });

  afterAll(async () => {
    await pg?.end();
  });

  test("the game detail carries community stats, likes and the viewer's like", async () => {
    // The write answers with the count the detail shows, after it
    expect(await GameService.like("carol", GAME)).toEqual({ liked: true, likes: 1 });
    expect(await GameService.like("bob", GAME)).toEqual({ liked: true, likes: 2 });
    expect(await GameService.like("bob", GAME)).toEqual({ liked: true, likes: 2 });
    expect(await GameService.unlike("carol", GAME)).toEqual({ liked: false, likes: 1 });
    const detail = await GameService.findById(GAME, "bob");
    expect(detail.community.total).toBe(3);
    expect(detail.community.statuses.finished).toBe(1);
    expect(detail.community.statuses.want_to_play).toBe(1);
    expect(detail.community.mastered).toBe(1);
    expect(detail.community.ratingCount).toBe(2);
    expect(detail.community.ratingAverage).toBe(7.5);
    expect(detail.community.histogram[8]).toBe(1);
    expect(detail.community.histogram[5]).toBe(1);
    expect(detail.community.grade).toBe(Grade.B);
    expect(detail.community.gradeCounts).toEqual({ S: 1, A: 0, B: 0, C: 1, D: 0, F: 0 });
    expect(detail.community.reviews).toBe(1);
    expect(detail.community.likes).toBe(1);
    expect(detail.viewer.liked).toBe(true);
    expect((await GameService.findById(GAME, "alice")).viewer.liked).toBe(false);
  });

  test("reviews carry emoji reactions, sort by top and notify the author", async () => {
    const before = await ReviewService.list({
      gameId: GAME,
      viewerId: "bob",
      limit: 10,
      offset: 0,
    });
    expect(before.results).toHaveLength(1);
    const review = before.results[0];
    expect(review.user.username).toBe("alice");
    expect(review.spoilers).toBe(true);
    expect(review.mastered).toBe(true);
    expect(review.likes).toBe(0);
    expect(review.reactions).toEqual([]);
    expect(review.myReaction).toBeNull();

    await ReviewService.react("bob", review.id, "🔥");
    await ReviewService.react("bob", review.id, ReactionEmoji.Clap); // a second emoji replaces the first
    await ReviewService.react("alice", review.id, ReactionEmoji.Clap); // reacting to yourself makes no notification
    // The write answers with the review's counts after it, as the cards carry them
    expect(await ReviewService.react("carol", review.id, ReactionEmoji.Heart)).toEqual({
      reaction: ReactionEmoji.Heart,
      likes: 3,
      reactions: [
        { emoji: ReactionEmoji.Clap, count: 2 },
        { emoji: ReactionEmoji.Heart, count: 1 },
      ],
    });
    await expect(ReviewService.react("carol", review.id, "🦄")).rejects.toThrow(/Unknown reaction/);
    const after = await ReviewService.list({
      gameId: GAME,
      viewerId: "bob",
      sort: ReviewSort.Top,
      limit: 10,
      offset: 0,
    });
    expect(after.results[0].likes).toBe(3);
    expect(after.results[0].reactions).toEqual([
      { emoji: ReactionEmoji.Clap, count: 2 },
      { emoji: ReactionEmoji.Heart, count: 1 },
    ]);
    expect(after.results[0].myReaction).toBe("👏");

    const notifications = await UserService.notifications("alice", { limit: 10 });
    expect(notifications.unread).toBe(2);
    expect(notifications.results.map((n) => [n.type, n.actor.username, n.emoji]).sort()).toEqual([
      ["review_reaction", "bob", "👏"],
      ["review_reaction", "carol", "❤️"],
    ]);
    expect(notifications.results[0].game?.id).toBe(GAME);

    expect(await ReviewService.unreact("bob", review.id)).toEqual({
      reaction: null,
      likes: 2,
      // Ties go by the emoji itself, as on the cards
      reactions: [
        { emoji: ReactionEmoji.Heart, count: 1 },
        { emoji: ReactionEmoji.Clap, count: 1 },
      ],
    });
    await ReviewService.unreact("carol", review.id);
    expect(
      (await ReviewService.list({ gameId: GAME, viewerId: null, limit: 10, offset: 0 })).results[0]
        .likes,
    ).toBe(1);

    // The author can turn reactions off
    await UserGameService.updateUserGame("alice", GAME, { allowReactions: false });
    await expect(ReviewService.react("bob", review.id, "🔥")).rejects.toThrow(
      /turned reactions off/,
    );
    await UserGameService.updateUserGame("alice", GAME, { allowReactions: true });
  });

  test("community only lists accounts after they choose a username", async () => {
    const { getUsers } = await import("@/routes/users/GET");
    await pg.query(
      `insert into "user" (id, name, email) values ('unfinished', 'New Member', 'new@example.com')`,
    );

    try {
      const request = (query: string) =>
        getUsers.handle(new Request(`http://localhost/users?${query}`));

      const firstPage = await request("sort=newest&limit=1&offset=0");
      expect(firstPage.status).toBe(200);
      expect(await firstPage.json()).toMatchObject({
        results: [{ username: expect.any(String) }],
        meta: { total: 3, limit: 1, offset: 0 },
      });

      const search = await request("q=New+Member");
      expect(search.status).toBe(200);
      expect(await search.json()).toEqual({
        results: [],
        meta: { total: 0, limit: 30, offset: 0 },
      });

      await pg.query(`update "user" set username = 'newmember' where id = 'unfinished'`);
      const completed = await request("q=New+Member");
      expect(completed.status).toBe(200);
      expect(await completed.json()).toMatchObject({
        results: [{ name: "New Member", username: "newmember" }],
        meta: { total: 1, limit: 30, offset: 0 },
      });
    } finally {
      await pg.query(`delete from "user" where id = 'unfinished'`);
    }
  });

  test("follow, connections, community search, feed and the follow notification", async () => {
    // The write answers with the follower count the profile shows, after it
    expect(await UserService.follow("bob", "alice")).toEqual({ following: true, followers: 1 });
    expect(await UserService.follow("carol", "alice")).toEqual({ following: true, followers: 2 });
    expect(await UserService.follow("carol", "alice")).toEqual({ following: true, followers: 2 });
    await expect(UserService.follow("alice", "alice")).rejects.toThrow();

    const profile = await UserService.findByUsername("alice", "bob");
    expect(profile.counts.followers).toBe(2);
    expect(profile.isFollowing).toBe(true);
    expect(profile.followsYou).toBe(false);

    const followers = await UserService.connections("alice", ConnectionKind.Followers, {
      limit: 10,
      offset: 0,
      viewerId: "bob",
    });
    expect(followers.results.map((u) => u.username).sort()).toEqual(["bob", "carol"]);

    const members = await UserService.search({
      q: "ali",
      sort: UserSort.Followers,
      limit: 10,
      offset: 0,
      viewerId: "bob",
    });
    expect(members.results).toHaveLength(1);
    expect(members.results[0]).toMatchObject({
      username: "alice",
      followersCount: 2,
      gamesCount: 1,
      isFollowing: true,
    });

    const feed = await UserService.feed("bob", { limit: 10, offset: 0 });
    expect(feed.results.map((i) => [i.user.username, i.game.id, i.status])).toEqual([
      ["alice", GAME, "finished"],
    ]);

    const notifications = await UserService.notifications("alice", { limit: 10 });
    expect(
      notifications.results
        .filter((n) => n.type === NotificationType.Follow)
        .map((n) => n.actor.username)
        .sort(),
    ).toEqual(["bob", "carol"]);
    await UserService.markNotificationsRead("alice");
    expect((await UserService.notifications("alice", { limit: 10 })).unread).toBe(0);

    expect(await UserService.unfollow("carol", "alice")).toEqual({
      following: false,
      followers: 1,
    });
    expect((await UserService.findByUsername("alice")).counts.followers).toBe(1);
  });

  test("lists are ordered, private ones are only the owner's, and membership is reported", async () => {
    const list = await ListService.create("alice", { name: "Favourites", description: "The best" });
    const secret = await ListService.create("alice", { name: "Secret", isPublic: false });
    await ListService.setGames(list.id, "alice", [OTHER_GAME, GAME]);
    await ListService.addGame(secret.id, "alice", GAME);
    await expect(ListService.addGame(list.id, "bob", GAME)).rejects.toThrow();
    await expect(ListService.setGames(list.id, "alice", [1])).rejects.toThrow(/Unknown games/);

    const detail = await ListService.get(list.id, null);
    expect(detail.games.map((g) => [g.id, g.position])).toEqual([
      [OTHER_GAME, 0],
      [GAME, 1],
    ]);
    expect(detail.covers).toHaveLength(2);

    expect((await ListService.forUser("alice", null)).map((l) => l.name)).toEqual(
      ["Secret", "Favourites"].filter((n) => n !== "Secret"),
    );
    expect((await ListService.forUser("alice", "alice")).map((l) => l.name).sort()).toEqual([
      "Favourites",
      "Secret",
    ]);
    await expect(ListService.get(secret.id, "bob")).rejects.toThrow();

    const membership = await ListService.membership("alice", GAME);
    expect(membership.map((m) => [m.name, m.contains]).sort()).toEqual([
      ["Favourites", true],
      ["Secret", true],
    ]);
    expect((await GameService.findById(GAME)).community.lists).toBe(1);

    await ListService.removeGame(list.id, "alice", GAME);
    expect((await ListService.get(list.id, null)).games.map((g) => g.id)).toEqual([OTHER_GAME]);
    await ListService.remove(list.id, "alice");
    await expect(ListService.get(list.id, "alice")).rejects.toThrow();
  });

  test("playthroughs feed the journal, which merges in finished entries", async () => {
    // Finished creation now records a first run. Replace it with this test's dated runs.
    for (const run of await UserGameService.listPlaythroughs("alice", GAME, "alice")) {
      await UserGameService.deletePlaythrough("alice", run.id);
    }
    await UserGameService.addPlaythrough("alice", GAME, {
      startedAt: "2025-03-01",
      endedAt: "2025-04-21",
      hours: 40.5,
      platformId: 6,
    });
    await UserGameService.addPlaythrough("alice", GAME, {
      startedAt: "2026-01-05",
      endedAt: null,
      note: "NG+",
    });
    await expect(
      UserGameService.addPlaythrough("alice", GAME, { startedAt: "yesterday" }),
    ).rejects.toThrow(/YYYY-MM-DD/);
    await expect(UserGameService.addPlaythrough("alice", OTHER_GAME, {})).rejects.toThrow();

    const journal = await UserService.journal("alice", null, {});
    expect(journal.private).toBe(false);
    expect(journal.results.map((i) => [i.kind, i.date])).toEqual([
      ["playthrough", "2026-01-05"],
      ["playthrough", "2025-04-21"],
    ]);
    expect(journal.results[1].hours).toBe(40.5);
    // Years cover the whole journal, newest first; without a limit the whole journal comes back
    expect(journal.years).toEqual([2026, 2025]);
    expect(journal.meta).toEqual({ total: 2, limit: 2, offset: 0 });
    const year2025 = await UserService.journal("alice", null, { year: 2025 });
    expect(year2025.results).toHaveLength(1);
    expect(year2025.years).toEqual([2026, 2025]);
    expect(year2025.meta.total).toBe(1);
    // Pages keep the order and the total
    const second = await UserService.journal("alice", null, { limit: 1, offset: 1 });
    expect(second.results.map((i) => i.date)).toEqual(["2025-04-21"]);
    expect(second.meta).toEqual({ total: 2, limit: 1, offset: 1 });
    expect(second.years).toEqual([2026, 2025]);

    // bob finished the other game without logging a playthrough: it shows up as an entry
    const added = await UserGameService.addUserGame("bob", OTHER_GAME, {
      status: UserGameStatus.Dropped,
      rating: 3,
      platformId: 6,
      endedAt: "2024-12-31",
    });
    // The answer carries the entry as the list serves it and the game's member numbers
    expect(added.entry?.id).toBe(OTHER_GAME);
    expect(added.entry?.userGameData.status).toBe(UserGameStatus.Dropped);
    expect(added.community.statuses[UserGameStatus.Dropped]).toBeGreaterThan(0);
    const bobs = await UserService.journal("bob", null, {});
    expect(bobs.results.map((i) => [i.kind, i.date, i.game.id])).toEqual([
      ["entry", "2024-12-31", OTHER_GAME],
    ]);
    expect(bobs.years).toEqual([2024]);
    expect(bobs.meta.total).toBe(1);
  });

  test("a private list hides the library, reviews, journal and feed from others", async () => {
    await UserService.updateProfile("alice", {
      listPublic: false,
      bio: "hi",
      links: ["https://example.com"],
    });
    expect((await UserService.findByUsername("alice")).listPublic).toBe(false);

    await expect(UserGameService.getUserGames("alice", { viewerId: "bob" })).rejects.toThrow(
      /private/,
    );
    await expect(UserGameService.getUserGames("alice", { viewerId: null })).rejects.toThrow(
      /private/,
    );
    expect((await UserGameService.getUserGames("alice", { viewerId: "alice" })).meta.total).toBe(1);

    expect(
      (await ReviewService.list({ gameId: GAME, viewerId: "bob", limit: 10, offset: 0 })).results,
    ).toHaveLength(0);
    expect(
      (await ReviewService.list({ gameId: GAME, viewerId: "alice", limit: 10, offset: 0 })).results,
    ).toHaveLength(1);
    const hidden = await UserService.journal("alice", "bob", {});
    expect(hidden.private).toBe(true);
    expect(hidden.years).toEqual([]);
    expect(hidden.meta.total).toBe(0);
    expect((await UserService.feed("bob", { limit: 10, offset: 0 })).results).toHaveLength(0);

    await expect(UserService.updateProfile("alice", { links: ["ftp://nope"] })).rejects.toThrow(
      /web link/,
    );
    await UserService.updateProfile("alice", { listPublic: true });
    expect(
      (await ReviewService.list({ gameId: GAME, viewerId: null, limit: 10, offset: 0 })).results,
    ).toHaveLength(1);
  });

  test("the profile carries library stats and badges, hidden with a private list", async () => {
    const year = new Date().getUTCFullYear();
    await UserGameService.addUserGame("carol", OTHER_GAME, {
      status: UserGameStatus.Finished,
      grade: Grade.A,
      platformId: 6,
      endedAt: `${year}-01-02`,
      mastered: true,
    });
    const carol = await UserService.findByUsername("carol", "bob");
    expect(carol.stats).toEqual({
      total: 2,
      finished: 1,
      graded: 1,
      mastered: 1,
      year,
      finishedThisYear: 1,
      typicalGrade: Grade.A,
      gradeCounts: { S: 0, A: 1, B: 0, C: 0, D: 0, F: 0 },
      statusCounts: {
        [UserGameStatus.Finished]: 1,
        [UserGameStatus.Playing]: 0,
        [UserGameStatus.Dropped]: 0,
        [UserGameStatus.Online]: 0,
        [UserGameStatus.OnHold]: 0,
        [UserGameStatus.WantToPlay]: 1,
        [UserGameStatus.Backlog]: 0,
      },
    });
    expect(carol.badges?.map((b) => b.id)).toEqual(Object.values(BadgeId));
    expect(carol.badges?.filter((b) => b.earned).map((b) => b.id)).toEqual([BadgeId.First]);

    // Of an even count the typical grade is the higher of the two middle ones
    await UserGameService.updateUserGame("carol", GAME, { grade: Grade.D });
    expect((await UserService.findByUsername("carol")).stats?.typicalGrade).toBe(Grade.A);
    await UserGameService.updateUserGame("carol", GAME, { grade: null });
    expect((await UserService.findByUsername("carol")).stats?.graded).toBe(1);

    await UserService.updateProfile("carol", { listPublic: false });
    const hidden = await UserService.findByUsername("carol", "bob");
    expect(hidden.stats).toBeNull();
    expect(hidden.badges).toBeNull();
    expect((await UserService.findByUsername("carol", "carol")).stats?.total).toBe(2);
    await UserService.updateProfile("carol", { listPublic: true });
    await UserGameService.deleteUserGame("carol", OTHER_GAME);
  });

  test("a grade is written as its band's middle and comes back next to the rating", async () => {
    const added = await UserGameService.updateUserGame("bob", GAME, { grade: Grade.S });
    expect(added.game.rating).toBe(9.5);
    expect(added.game.grade).toBe(Grade.S);
    expect(added.entry?.userGameData.grade).toBe(Grade.S);
    await expect(
      UserGameService.updateUserGame("bob", GAME, { grade: Grade.A, rating: 8 }),
    ).rejects.toThrow(/not both/);
    const back = await UserGameService.updateUserGame("bob", GAME, { rating: 6 });
    expect(back.entry?.userGameData.grade).toBe(Grade.C);
    const index = await UserGameService.getLibraryIndex("bob", null);
    expect(index.results.find((e) => e.id === GAME)?.userGameData.grade).toBe(Grade.C);
  });

  test("a library pages with a status, a search and a sort, and has a light index", async () => {
    const all = await UserGameService.getUserGames("alice", { viewerId: "alice" });
    const index = await UserGameService.getLibraryIndex("alice", "alice");
    expect(index.results.map((e) => e.id)).toEqual(all.results.map((e) => e.id));
    const first = index.results[0];
    expect(Object.keys(first).sort()).toEqual([
      "cover",
      "firstReleaseDate",
      "id",
      "name",
      "userGameData",
    ]);
    expect("review" in first.userGameData).toBe(false);

    const page = await UserGameService.getUserGames("alice", {
      viewerId: "alice",
      limit: 1,
      sort: LibrarySort.Name,
    });
    expect(page.results).toHaveLength(1);
    expect(page.meta.total).toBe(all.results.length);

    const finished = await UserGameService.getUserGames("alice", {
      viewerId: "alice",
      status: UserGameStatus.Finished,
    });
    expect(finished.results.every((e) => e.userGameData.status === UserGameStatus.Finished)).toBe(
      true,
    );

    const term = first.name.slice(0, 6).toLowerCase();
    const found = await UserGameService.getUserGames("alice", { viewerId: "alice", q: term });
    expect(found.results.map((e) => e.id)).toEqual(
      index.results.filter((e) => e.name.toLowerCase().includes(term)).map((e) => e.id),
    );
    expect(found.results.length).toBeGreaterThan(0);

    const one = await UserGameService.getEntry("alice", all.results[0].id, "alice");
    expect(one.userGameData.id).toBe(all.results[0].userGameData.id);
    await expect(UserGameService.getEntry("alice", 1, "alice")).rejects.toThrow();
  });

  test("the home page comes in one answer, with the personal parts only for a member", async () => {
    const guest = await HomeService.load(null);
    expect(guest.feed).toBeNull();
    expect(guest.forYou).toBeNull();
    expect(Array.isArray(guest.trending)).toBe(true);
    expect(guest.tasteMatches).toBeNull();
    const member = await HomeService.load("bob");
    expect(Array.isArray(member.feed)).toBe(true);
    expect(Array.isArray(member.forYou)).toBe(true);
    expect(Array.isArray(member.tasteMatches)).toBe(true);
  });

  test("the home week comes as seven UTC days with counts, covers first, and the year's best", async () => {
    const DAY = 86_400;
    const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
    const year = new Date().getUTCFullYear();
    // [id, release, rating count, rating, cover]
    const rows = [
      [930201, today + 3600, 50, null, true],
      [930202, today + 7200, 900, null, false],
      [930203, today + 2 * DAY, 10, null, true],
      [930204, today + 7 * DAY, 10, null, true],
      [930205, Math.floor(Date.UTC(year, 0, 2) / 1000), 80, 97, true],
    ] as const;
    for (const [id, release, votes, rating, withCover] of rows) {
      await pg.query(
        `insert into game (id, name, slug, total_rating_count, total_rating, first_release_date)
         values ($1, $2, $2, $3, $4, $5)`,
        [id, `week-${id}`, votes, rating, release],
      );
      if (withCover) {
        await pg.query(`insert into cover (id, game_id, hash) values ($1, $2, 'co1')`, [
          id + 1000,
          id,
        ]);
      }
    }
    const home = await HomeService.load(null);
    const dates = Array.from({ length: 7 }, (_, i) =>
      new Date((today + i * DAY) * 1000).toISOString().slice(0, 10),
    );
    expect(home.thisWeek.map((d) => d.date)).toEqual(dates);
    expect(home.thisWeek.map((d) => d.count)).toEqual([2, 0, 1, 0, 0, 0, 0]);
    // The day's game with a cover goes before a more popular one without
    expect(home.thisWeek[0].games.map((g) => g.id)).toEqual([930201, 930202]);
    expect(home.thisWeek[2].games.map((g) => g.id)).toEqual([930203]);
    expect(home.bestOfYear.year).toBe(year);
    expect(home.bestOfYear.games[0].id).toBe(930205);
    await pg.query(`delete from game where id = any($1)`, [rows.map(([id]) => id)]);
  });

  test("the catalog browse honours filters and the member-based sorts", async () => {
    const wanted = await GameService.findGames({ sort: GameSort.Wanted, limit: 10 });
    expect(wanted.results[0].id).toBe(GAME);
    const played = await GameService.findGames({ sort: GameSort.Played, limit: 10 });
    expect(played.results.map((g) => g.id)).toEqual([GAME, OTHER_GAME]);
    // A page past the members' games continues with the rest of the catalog, without repeats
    const second = await GameService.findGames({ sort: GameSort.Wanted, limit: 1, offset: 1 });
    expect(second.results).toHaveLength(1);
    expect(second.results[0].id).not.toBe(GAME);
    expect((await GameService.findGames({ year: 2020, sort: GameSort.Date })).meta.total).toBe(2);
    expect((await GameService.findGames({ year: 2021 })).meta.total).toBe(0);
    expect(
      (await GameService.findGames({ ids: [OTHER_GAME, GAME] })).results.map((g) => g.id),
    ).toEqual([GAME, OTHER_GAME]);
    expect((await GameService.findGames({ platformId: 6 })).meta.total).toBe(0);
  });

  test("Steam playtime adds up per day for the activity map, within the last year", async () => {
    const { SteamService } = await import("@/modules/steam/service");
    await pg.query(
      `insert into steam_playtime (user_id, game_id, day, minutes) values
         ('alice', $1, current_date - 1, 90), ('alice', $2, current_date - 1, 30),
         ('alice', $1, current_date - 3, 45), ('alice', $1, current_date - 400, 600)`,
      [GAME, OTHER_GAME],
    );
    const { days } = await SteamService.activity("alice");
    expect(days.map((d) => d.minutes)).toEqual([45, 120]);
    expect(days[1].games.map((g) => [g.id, g.minutes])).toEqual([
      [GAME, 90],
      [OTHER_GAME, 30],
    ]);
    expect((await SteamService.activity("bob")).days).toEqual([]);
  });

  test("the showcase deals well-known games with their scores, each once", async () => {
    await pg.query(`update game set total_rating = 95, total_rating_count = 500 where id = $1`, [
      GAME,
    ]);
    await pg.query(`update game set total_rating = 35, total_rating_count = 500 where id = $1`, [
      OTHER_GAME,
    ]);
    const { showcase } = await import("@/modules/game/showcase");
    const first = await showcase();
    expect(first.games.map((g) => g.id).sort()).toEqual([GAME, OTHER_GAME].sort());
    expect(first.games.find((g) => g.id === GAME)).toMatchObject({
      score: 95,
      grade: Grade.S,
      cover: expect.stringContaining("co1234"),
    });
    expect(first.games.find((g) => g.id === OTHER_GAME)?.grade).toBe(Grade.F);
    // Two games fit one page: there is no next one, and the page after it is empty
    expect(first.nextPage).toBeNull();
    expect((await showcase(first.seed, 1)).games).toEqual([]);
    await pg.query(
      `update game set total_rating = null, total_rating_count = 100 where id in ($1, $2)`,
      [GAME, OTHER_GAME],
    );
  });

  test("the release calendar counts per UTC day and can keep only popular games", async () => {
    // Both seeded games release at 1600000000 = 2020-09-13 12:26:40 UTC
    const range = { releasedFrom: 1598918400, releasedTo: 1601510399 }; // September 2020
    // A day carries the covers of its most popular games
    expect((await GameService.releaseDays(range)).days).toEqual([
      {
        date: "2020-09-13",
        count: 2,
        covers: [
          "https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg",
          "https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg",
        ],
      },
    ]);
    await pg.query(`update game set is_popular = true where id = $1`, [GAME]);
    expect((await GameService.releaseDays({ ...range, popular: true })).days).toEqual([
      {
        date: "2020-09-13",
        count: 1,
        covers: ["https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg"],
      },
    ]);
    const popular = await GameService.findGames({
      ...range,
      popular: true,
      sort: GameSort.Popular,
    });
    expect(popular.results.map((g) => g.id)).toEqual([GAME]);
    await pg.query(`update game set is_popular = false where id = $1`, [GAME]);
    // Follows before release make an unrated game hot too
    await pg.query(`update game set hypes = 25 where id = $1`, [OTHER_GAME]);
    expect((await GameService.releaseDays({ ...range, popular: true })).days).toEqual([
      {
        date: "2020-09-13",
        count: 1,
        covers: ["https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg"],
      },
    ]);
    await pg.query(`update game set hypes = null where id = $1`, [OTHER_GAME]);
  });

  test("a member's calendar counts and lists only their own games", async () => {
    await pg.query(
      `insert into "user" (id, name, email, email_verified, created_at, updated_at, username)
       values ('dave', 'DAVE', 'dave@example.com', true, now(), now(), 'dave')`,
    );
    await UserGameService.addUserGame("dave", OTHER_GAME, { status: UserGameStatus.Backlog });
    const range = { releasedFrom: 1598918400, releasedTo: 1601510399 }; // September 2020
    expect((await GameService.releaseDays({ ...range, ownerId: "dave" })).days).toEqual([
      {
        date: "2020-09-13",
        count: 1,
        covers: ["https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg"],
      },
    ]);
    const day = await GameService.findGames({
      releasedFrom: 1599955200,
      releasedTo: 1599955200 + 86_399,
      ownerId: "dave",
      sort: GameSort.Popular,
    });
    expect(day.results.map((g) => g.id)).toEqual([OTHER_GAME]);
    expect(day.meta.total).toBe(1);
    expect((await GameService.releaseDays({ ...range, ownerId: "nobody" })).days).toEqual([]);
  });

  test("the activity map scores the member's days and sets levels by quartiles", async () => {
    const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    // Today: OTHER_GAME finished (the add and the finish count, the edit was the finish)
    await UserGameService.updateUserGame("dave", OTHER_GAME, {
      status: UserGameStatus.Finished,
      endedAt: dayAgo(0),
    });
    // Ten days ago added, edited two days ago, and 130 Steam minutes that day (3 started hours)
    await pg.query(
      `insert into user_games (user_id, game_id, status, added_at, updated_at)
       values ('dave', $1, 'playing', now() - interval '10 days', now() - interval '2 days')`,
      [GAME],
    );
    await pg.query(
      `insert into steam_playtime (user_id, game_id, day, minutes) values
         ('dave', $1, current_date - 2, 130), ('dave', $1, current_date - 400, 60)`,
      [GAME],
    );
    const group = (count: number, games: [string, number | null][] = []) => ({
      count,
      games: games.map(([name, minutes]) => ({ name, minutes })),
    });
    const none = group(0);
    const { days } = await UserService.activity("dave", null, { tz: "Nowhere/Atlantis" });
    expect(days).toEqual([
      {
        date: dayAgo(10),
        level: 1,
        minutes: 0,
        added: group(1, [["Social Quest", null]]),
        finished: none,
        dropped: none,
        updated: none,
        played: none,
      },
      {
        date: dayAgo(2),
        level: 4,
        minutes: 130,
        added: none,
        finished: none,
        dropped: none,
        updated: group(1, [["Social Quest", null]]),
        played: group(1, [["Social Quest", 130]]),
      },
      {
        date: dayAgo(0),
        level: 2,
        minutes: 0,
        added: group(1, [["Social Quest II", null]]),
        finished: group(1, [["Social Quest II", null]]),
        dropped: none,
        updated: none,
        played: none,
      },
    ]);
    // A shorter window keeps only the last days
    expect((await UserService.activity("dave", null, { days: 3 })).days).toHaveLength(2);
    await pg.query(`update "user" set list_public = false where id = 'dave'`);
    expect(UserService.activity("dave", null, {})).rejects.toThrow("This list is private");
    expect((await UserService.activity("dave", "dave", {})).days).toHaveLength(3);
  });

  test("recommendations follow liked games to their similar games, never to owned ones", async () => {
    const { RecommendationService } = await import("@/modules/recommendation/service");
    const ids = async (userId: string) =>
      (await RecommendationService.forUser(userId, 10)).results.map((g) => g.id);
    await pg.query(`update game set similar_game_ids = $2 where id = $1`, [GAME, [OTHER_GAME]]);
    // Graded S, and an ungraded wishlist entry (rating 0) still counts as a hint
    expect(await ids("alice")).toEqual([OTHER_GAME]);
    expect(await ids("carol")).toEqual([OTHER_GAME]);
    // Bob already has it
    expect(await ids("bob")).toEqual([]);
    // A low grade pushes the neighbours away
    await pg.query(`update user_games set rating = 2 where user_id = 'alice' and game_id = $1`, [
      GAME,
    ]);
    expect(await ids("alice")).toEqual([]);
    await pg.query(`update user_games set rating = 9 where user_id = 'alice' and game_id = $1`, [
      GAME,
    ]);
    await pg.query(`update game set similar_game_ids = '{}' where id = $1`, [GAME]);
  });

  test("taste matches compare grades on shared games, closest first, public lists only", async () => {
    const { TasteService } = await import("@/modules/taste/service");
    const TASTE = [930101, 930102, 930103];
    for (const id of TASTE) {
      await pg.query(
        `insert into game (id, name, slug, first_release_date) values ($1, $2, $2, 1600000000)`,
        [id, `taste-${id}`],
      );
    }
    const grade = (username: string, ratings: number[]) =>
      Promise.all(
        TASTE.map((id, i) =>
          UserGameService.addUserGame(username, id, {
            status: UserGameStatus.Finished,
            rating: ratings[i],
            platformId: 6,
          }),
        ),
      );
    await grade("alice", [9.5, 8.5, 2.5]);
    await grade("bob", [9.5, 7.5, 2.5]);
    await grade("carol", [2.5, 2.5, 9.5]);
    const matches = await TasteService.matches("alice", 10);
    // Bob is a point apart on average over four games (Social Quest too), Carol nearly seven
    // over three (her Social Quest has no grade)
    expect(matches.results.map((m) => [m.username, m.shared, m.agreement])).toEqual([
      ["bob", 4, 88],
      ["carol", 3, 17],
    ]);
    expect(matches.results[0].games.map((g) => g.id)).toEqual([930101, 930102, GAME]);
    // A private list keeps its grades out of anyone's matches
    await pg.query(`update "user" set list_public = false where id = 'carol'`);
    expect((await TasteService.matches("alice", 10)).results.map((m) => m.username)).toEqual([
      "bob",
    ]);
    await pg.query(`update "user" set list_public = true where id = 'carol'`);
  });

  test("connecting a proven Steam account moves it off anyone else and survives a private library", async () => {
    const { SteamService } = await import("@/modules/steam/service");
    const STEAM_ID = "76561199000000001";
    await pg.query(`update "user" set steam_id = $1, steam_name = 'old' where id = 'bob'`, [
      STEAM_ID,
    ]);
    const realFetch = globalThis.fetch;
    // Steam stubbed: the summary is public, the game details private
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("GetPlayerSummaries")) {
        return Response.json({
          response: {
            players: [
              {
                personaname: "alice_on_steam",
                profileurl: "https://s/a",
                avatarfull: "https://s/a.jpg",
              },
            ],
          },
        });
      }
      return Response.json({ response: {} });
    }) as unknown as typeof fetch;
    try {
      expect(await SteamService.connect("alice", STEAM_ID)).toBe(SteamConnectResult.Private);
    } finally {
      globalThis.fetch = realFetch;
    }
    const { rows } = await pg.query(
      `select id, steam_id, steam_name from "user" where id in ('alice', 'bob') order by id`,
    );
    expect(rows).toEqual([
      { id: "alice", steam_id: STEAM_ID, steam_name: "alice_on_steam" },
      { id: "bob", steam_id: null, steam_name: null },
    ]);
    await pg.query(
      `update "user" set steam_id = null, steam_name = null, steam_profile_url = null, steam_avatar_url = null where id = 'alice'`,
    );
  });
});
