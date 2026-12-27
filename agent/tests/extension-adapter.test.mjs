// Adapter regression tests.
//
// The whole point of the phase-1 adapter is that Tier 1 is *optional*: if a
// Platform API is missing, returns nothing, or throws, the tool must silently
// keep its original Web API path. These tests load the extension IIFE inside a
// stubbed Spotify client (node:vm) and assert exactly that contract.
//
// Run: node --test tests/*.test.mjs   (or: npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT_PATH = resolve(__dirname, "..", "..", "app", "euterpe-extension", "euterpe.js");

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

/** Loads the extension in a stubbed client and exposes window.euterpe. */
function loadExtension(opts = {}) {
  const fetchCalls = [];
  const windowObj = { addEventListener() {}, euterpe: undefined };
  windowObj.top = windowObj;

  const fetchImpl = (url, init) => {
    const u = String(url);
    fetchCalls.push(u);
    if (u.endsWith("/config")) return Promise.resolve(response({ version: "0.1.0", secret: "test" }));
    const r = opts.apiResponse ? opts.apiResponse(u, init) : null;
    if (r) return Promise.resolve(response(r.body, r.status === undefined ? 200 : r.status));
    return Promise.resolve(response({}, 404));
  };

  class FakeWebSocket {
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
    }
    send() {}
    close() {}
  }

  const store = new Map();
  const sandbox = {
    Spicetify: {
      CosmosAsync: { get: async () => ({}) },
      Config: { version: "2.45.3" },
      Locale: { getLocale: () => "en" },
      URI: {},
      Player: opts.player || { addEventListener() {}, data: null },
      GraphQL: opts.graphql,
      Platform: Object.assign(
        {
          AuthorizationAPI: {
            getState: () => ({ token: { accessToken: "test-token" } }),
            tryAuthorize: async () => true,
          },
        },
        opts.platform || {}
      ),
    },
    window: windowObj,
    navigator: { language: "en", userAgent: "node-test" },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    fetch: fetchImpl,
    WebSocket: FakeWebSocket,
    setTimeout: (fn, ms) => opts.throttleTimers && ms <= 120 ? setTimeout(fn, ms) : 0,
    clearTimeout: () => {},
    console,
    URLSearchParams,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    Date,
    JSON,
    Promise,
    Error,
    Set,
    Map,
    RegExp,
  };
  sandbox.globalThis = sandbox;

  vm.runInContext(readFileSync(EXT_PATH, "utf8"), vm.createContext(sandbox), { filename: "euterpe.js" });
  return { euterpe: windowObj.euterpe, fetchCalls };
}

test("get_playlists: Platform answers -> source=platform, Web API untouched", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    platform: {
      LibraryAPI: {
        getContents: async () => ({
          items: [{ uri: "spotify:playlist:p1", name: "Mix", numberOfItemsPerLinkType: [{ numItems: 3 }] }],
        }),
      },
    },
  });

  const res = await euterpe.execSpotifyTool("get_playlists", {});

  assert.equal(res.ok, true);
  assert.equal(res.data.source, "platform");
  assert.equal(res.data.total, 1);
  assert.equal(res.data.playlists[0].id, "p1");
  assert.equal(res.data.playlists[0].tracks, 3);
  assert.ok(!fetchCalls.some((u) => u.includes("/me/playlists")), "must not hit the Web API");
});

test("get_playlists: Platform throws -> falls back to the Web API", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    platform: {
      LibraryAPI: {
        getContents: async () => {
          throw new Error("boom");
        },
      },
    },
    apiResponse: (u) =>
      u.includes("/me/playlists")
        ? { body: { items: [{ id: "w1", uri: "spotify:playlist:w1", name: "Web", tracks: { total: 2 }, images: [] }] } }
        : { status: 404, body: {} },
  });

  const res = await euterpe.execSpotifyTool("get_playlists", {});

  assert.equal(res.ok, true);
  assert.equal(res.data.source, "webapi");
  assert.equal(res.data.playlists[0].name, "Web");
  assert.ok(fetchCalls.some((u) => u.includes("/me/playlists")), "must fall back to the Web API");
});

test("get_playlists: ownership filters before pagination and keeps editable followed playlists separate", async () => {
  const { euterpe } = loadExtension({ platform: {
    UserAPI: { getUser: async () => ({ username: 'me' }) },
    LibraryAPI: { getContents: async () => ({ items: [
      { uri: 'spotify:playlist:p1', name: 'Followed', owner: { username: 'other' }, canEdit: true },
      { uri: 'spotify:playlist:p2', name: 'Mine', owner: { username: 'me' }, images: [{ url: 'spotify:image:' + 'a'.repeat(40) }] },
      { uri: 'spotify:playlist:p3', name: 'Unknown' },
    ] }) },
  } });
  const mine = await euterpe.execSpotifyTool('get_playlists', { ownership: 'owned', limit: 1 });
  assert.equal(mine.data.total, 1);
  assert.equal(mine.data.playlists[0].id, 'p2');
  assert.equal(mine.data.playlists[0].is_owned, true);
  assert.equal(mine.data.playlists[0].image, 'https://i.scdn.co/image/' + 'a'.repeat(40));
  const followed = await euterpe.execSpotifyTool('get_playlists', { ownership: 'followed' });
  assert.equal(followed.data.total, 1);
  assert.equal(followed.data.playlists[0].id, 'p1');
  assert.equal(followed.data.playlists[0].is_owned, false);
  const last = await euterpe.execSpotifyTool('get_playlists', { offset: 2, limit: 1 });
  assert.equal(last.data.total, 3);
  assert.equal(last.data.playlists[0].is_owned, null);
  const invalid = await euterpe.execSpotifyTool('get_playlists', { ownership: 'invalid' });
  assert.equal(invalid.ok, false);
});

test("get_playlists: Web API ownership includes playlists beyond the first page", async () => {
  const { euterpe } = loadExtension({ throttleTimers: true, apiResponse: u => {
    if (u.includes('/me/playlists')) {
      const offset = Number(new URL(u).searchParams.get('offset'));
      return { body: { items: offset === 0
        ? Array.from({length:50}, (_,i)=>({id:'f'+i,owner:{id:'other'},images:[]}))
        : [{id:'mine',owner:{id:'me'},images:[{url:'https://i.scdn.co/image/cover'}]}] } };
    }
    if (u.endsWith('/me')) return {body:{id:'me'}};
    return {status:404,body:{}};
  } });
  const res = await euterpe.execSpotifyTool('get_playlists', {ownership:'owned'});
  assert.equal(res.ok,true);
  assert.equal(res.data.total,1);
  assert.equal(res.data.playlists[0].id,'mine');
  assert.equal(res.data.playlists[0].image,'https://i.scdn.co/image/cover');
});

test("get_saved_tracks: empty Platform result -> falls back to the Web API", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    platform: { LibraryAPI: { getTracks: async () => ({ items: [] }) } },
    apiResponse: (u) =>
      u.includes("/me/tracks")
        ? {
            body: {
              items: [
                {
                  added_at: "2026-01-01T00:00:00Z",
                  track: { uri: "spotify:track:t9", name: "Song", artists: [{ name: "A" }], album: { name: "Alb" }, duration_ms: 1000 },
                },
              ],
            },
          }
        : { status: 404, body: {} },
  });

  const res = await euterpe.execSpotifyTool("get_saved_tracks", {});

  assert.equal(res.ok, true);
  assert.equal(res.data.length, 1);
  assert.equal(res.data[0].uri, "spotify:track:t9");
  assert.equal(res.data[0].album, "Alb");
  assert.ok(fetchCalls.some((u) => u.includes("/me/tracks")));
});

test("add_tracks: Platform answers -> Web API untouched", async () => {
  let seen = null;
  const { euterpe, fetchCalls } = loadExtension({
    platform: {
      PlaylistAPI: {
        add: async (uri, uris) => {
          seen = { uri, uris };
        },
      },
    },
  });

  const res = await euterpe.execSpotifyTool("add_tracks", {
    playlist_id: "spotify:playlist:p1",
    uris: ["spotify:track:t1"],
  });

  assert.equal(res.ok, true);
  // Cross-realm objects: compare fields, not structural identity (a value
  // produced inside the vm context has a different Object.prototype).
  assert.equal(res.data.added, 1);
  assert.equal(seen.uri, "spotify:playlist:p1");
  assert.equal(seen.uris.length, 1);
  assert.equal(seen.uris[0], "spotify:track:t1");
  assert.ok(!fetchCalls.some((u) => u.includes("/playlists/")), "must not hit the Web API");
});

test("get_related_artists: Web API 403 -> GraphQL resilience path answers", async () => {
  const { euterpe } = loadExtension({
    apiResponse: () => ({ status: 403, body: {} }),
    graphql: {
      Definitions: { queryArtistOverview: { name: "queryArtistOverview", sha256Hash: "0".repeat(64) } },
      Request: async () => ({
        data: {
          artistUnion: {
            relatedContent: {
              relatedArtists: { items: [{ id: "a1", uri: "spotify:artist:a1", profile: { name: "Related One" } }] },
            },
          },
        },
      }),
    },
  });

  const res = await euterpe.execSpotifyTool("get_related_artists", { artist_id: "spotify:artist:root" });

  assert.equal(res.ok, true);
  assert.equal(res.data.length, 1);
  assert.equal(res.data[0].name, "Related One");
  assert.equal(res.data[0].uri, "spotify:artist:a1");
});

test("get_artist: GraphQL first (Web API is rate limited), exposes biography", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    graphql: {
      Definitions: { queryArtistOverview: { name: "queryArtistOverview", sha256Hash: "0".repeat(64) } },
      Request: async () => ({
        data: {
          artistUnion: {
            id: "a1",
            uri: "spotify:artist:a1",
            profile: { name: "The Band", biography: { text: "Bio text" } },
            stats: { followers: 42, monthlyListeners: 7 },
            visuals: { avatarImage: { sources: [{ url: "img" }] } },
          },
        },
      }),
    },
  });

  const res = await euterpe.execSpotifyTool("get_artist", { artist_id: "spotify:artist:a1" });

  assert.equal(res.ok, true);
  assert.equal(res.data.name, "The Band");
  assert.equal(res.data.biography, "Bio text");
  assert.equal(res.data.followers, 42);
  assert.equal(res.data.monthly_listeners, 7);
  assert.equal(res.data.image, "img");
  assert.ok(!fetchCalls.some((u) => u.includes("/artists/")), "must not hit the rate-limited Web API");
});

test("get_several_tracks: single id resolves via GraphQL, no Web call", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    graphql: {
      Definitions: { getTrack: { name: "getTrack", sha256Hash: "0".repeat(64) } },
      Request: async () => ({
        data: {
          trackUnion: {
            uri: "spotify:track:t1",
            name: "Song",
            duration: { totalMilliseconds: 1234 },
            albumOfTrack: { name: "Alb", coverArt: { sources: [{ url: "c" }] } },
            firstArtist: { items: [{ uri: "spotify:artist:a1", profile: { name: "A" } }] },
            otherArtists: { items: [] },
          },
        },
      }),
    },
  });

  const res = await euterpe.execSpotifyTool("get_several_tracks", { ids: ["t1"] });

  assert.equal(res.ok, true);
  assert.equal(res.data.length, 1);
  assert.equal(res.data[0].name, "Song");
  assert.equal(res.data[0].duration_ms, 1234);
  assert.equal(res.data[0].artists[0], "A");
  assert.ok(!fetchCalls.some((u) => u.includes("/tracks?ids=")), "must not hit the Web API");
});

test("search_spotify: GraphQL extracts entities structurally, no Web call", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    graphql: {
      Definitions: { searchModalResults: { name: "searchModalResults", sha256Hash: "0".repeat(64) } },
      Request: async () => ({
        data: {
          searchV2: {
            topResultsV2: {
              itemsV2: [
                { matchedFields: ["name"], item: { __typename: "TrackResponseWrapper", data: { uri: "spotify:track:t1", name: "Song", id: "t1" } } },
                { matchedFields: ["name"], item: { __typename: "ArtistResponseWrapper", data: { uri: "spotify:artist:a1", name: "Artist", id: "a1" } } },
              ],
            },
          },
        },
      }),
    },
  });

  const res = await euterpe.execSpotifyTool("search_spotify", { q: "x" });

  assert.equal(res.ok, true);
  assert.equal(res.data.source, "graphql");
  assert.equal(res.data.tracks.length, 1);
  assert.equal(res.data.tracks[0].uri, "spotify:track:t1");
  assert.equal(res.data.artists.length, 1);
  assert.equal(res.data.artists[0].name, "Artist");
  assert.ok(!fetchCalls.some((u) => u.includes("/search?")), "must not hit the Web API");
});

test("unknown tool -> reports tool_not_implemented instead of throwing", async () => {
  const { euterpe } = loadExtension({ platform: {} });

  const res = await euterpe.execSpotifyTool("does_not_exist", {});

  assert.equal(res.ok, false);
  assert.match(String(res.code), /tool_not_implemented/);
});

test("get_currently_playing: reads the client player state, no Web API call", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    player: {
      addEventListener() {},
      // Field names exactly as measured in phase 0: positionAsOfTimestamp +
      // timestamp, and `duration` as a number of milliseconds.
      data: {
        isPaused: false,
        timestamp: Date.now(),
        positionAsOfTimestamp: 1234,
        duration: 2000,
        shuffle: false,
        repeat: 0,
        context: { uri: "spotify:playlist:p1" },
        item: {
          uri: "spotify:track:t1",
          name: "Song",
          artists: [{ name: "A" }],
          album: { name: "Alb" },
        },
      },
    },
  });

  const res = await euterpe.execSpotifyTool("get_currently_playing", {});

  assert.equal(res.ok, true);
  assert.equal(res.data.is_playing, true);
  assert.ok(res.data.progress_ms >= 1234, "progress advances from positionAsOfTimestamp");
  assert.equal(res.data.duration_ms, 2000);
  assert.equal(res.data.context_uri, "spotify:playlist:p1");
  assert.equal(res.data.track.uri, "spotify:track:t1");
  assert.equal(res.data.track.album, "Alb");
  assert.ok(!fetchCalls.some((u) => u.includes("/me/player")), "must not hit the Web API");
});

test("get_currently_playing: nothing playing -> null, not an error", async () => {
  const { euterpe } = loadExtension({ player: { addEventListener() {}, data: null } });

  const res = await euterpe.execSpotifyTool("get_currently_playing", {});

  assert.equal(res.ok, true);
  assert.equal(res.data, null);
});

test("get_player_state: reports shuffle/repeat/volume from the real fields", async () => {
  const { euterpe } = loadExtension({
    platform: { PlaybackAPI: { getVolume: () => 0.5 } },
    player: {
      addEventListener() {},
      data: {
        isPaused: true,
        timestamp: Date.now(),
        positionAsOfTimestamp: 0,
        duration: 1000,
        shuffle: true,
        repeat: 2,
        speed: 1,
        item: { uri: "spotify:track:t1", name: "S", artists: [{ name: "A" }], album: { name: "Al" } },
      },
    },
  });

  const res = await euterpe.execSpotifyTool("get_player_state", {});

  assert.equal(res.ok, true);
  assert.equal(res.data.is_playing, false);
  assert.equal(res.data.shuffle, true);
  assert.equal(res.data.repeat, 2);
  assert.equal(res.data.duration_ms, 1000);
  assert.equal(res.data.volume, 0.5);
  assert.equal(res.data.track.name, "S");
});

test("get_player_queue: normalizes current / nextUp / queued", async () => {
  const { euterpe } = loadExtension({
    platform: {
      PlayerAPI: {
        getQueue: async () => ({
          current: { item: { uri: "spotify:track:c", name: "Cur", artists: [{ name: "A" }], album: { name: "Al" } } },
          nextUp: [{ item: { uri: "spotify:track:n", name: "Next", artists: [{ name: "B" }], album: { name: "Al2" } } }],
          queued: [],
        }),
      },
    },
  });

  const res = await euterpe.execSpotifyTool("get_player_queue", {});

  assert.equal(res.ok, true);
  assert.equal(res.data.current.uri, "spotify:track:c");
  assert.equal(res.data.next_up.length, 1);
  assert.equal(res.data.next_up[0].name, "Next");
});

test("player_control: dispatches to the client player, validates args, never hits the Web API", async () => {
  const calls = [];
  const player = { addEventListener() {}, data: null };
  for (const m of ["play", "pause", "togglePlay", "next", "back", "seek", "setShuffle", "setRepeat", "setVolume", "setMute"]) {
    player[m] = (...a) => calls.push([m, ...a]);
  }
  const { euterpe, fetchCalls } = loadExtension({ player });

  assert.equal((await euterpe.execSpotifyTool("player_control", { action: "pause" })).ok, true);
  assert.equal((await euterpe.execSpotifyTool("player_control", { action: "seek", position_ms: 5000 })).ok, true);
  assert.equal((await euterpe.execSpotifyTool("player_control", { action: "volume", volume: 2 })).ok, true);

  const bad = await euterpe.execSpotifyTool("player_control", { action: "seek" });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "missing_position_ms");

  const unknown = await euterpe.execSpotifyTool("player_control", { action: "nope" });
  assert.equal(unknown.ok, false);
  assert.match(String(unknown.code), /unknown_action/);

  // Cross-realm arrays: compare contents, not structural identity.
  assert.equal(calls[0].join(","), "pause");
  assert.equal(calls[1].join(","), "seek,5000");
  assert.equal(calls[2].join(","), "setVolume,1"); // clamped into 0..1
  assert.ok(!fetchCalls.some((u) => u.includes("/me/player")), "must not hit the Web API");
});

test("resolve_tracks: matches [{ artist, title }] via GraphQL/Cosmos and returns URIs", async () => {
  const { euterpe, fetchCalls } = loadExtension({
    graphql: {
      Definitions: { searchModalResults: { name: "searchModalResults", sha256Hash: "0".repeat(64) } },
      Request: async (def, vars) => {
        const term = String(vars.searchTerm || "").toLowerCase();
        const id = term.includes("radiohead") ? "radiohead_creep" : "queen_bohemian";
        const name = term.includes("radiohead") ? "Creep" : "Bohemian Rhapsody";
        return {
          data: {
            searchV2: {
              topResultsV2: {
                itemsV2: [
                  { item: { data: { uri: `spotify:track:${id}`, name, id } } },
                ],
              },
            },
          },
        };
      },
    },
  });

  const res = await euterpe.execSpotifyTool("resolve_tracks", {
    tracks: [
      { artist: "Radiohead", title: "Creep" },
      { artist: "Queen", title: "Bohemian Rhapsody" },
      "spotify:track:already_resolved",
    ],
  });

  assert.equal(res.ok, true);
  assert.equal(res.data.total, 3);
  assert.equal(res.data.resolved_count, 3);
  assert.equal(
    res.data.uris.join(","),
    "spotify:track:radiohead_creep,spotify:track:queen_bohemian,spotify:track:already_resolved"
  );
  assert.equal(res.data.results[0].matched, true);
  assert.equal(res.data.results[0].matched_title, "Creep");
  assert.ok(!fetchCalls.some((u) => u.includes("/search")), "must use internal GraphQL without hitting Web API");
});

test("batch_create_playlists: auto-resolves non-URI track strings in background before creation", async () => {
  let createdPayload = null;
  const { euterpe, fetchCalls } = loadExtension({
    platform: {
      RootlistAPI: {
        createPlaylist: async (name) => ({ uri: "spotify:playlist:new_pl_id", name }),
      },
      PlaylistAPI: {
        add: async (uri, uris) => {
          createdPayload = { uri, uris };
          return true;
        },
      },
    },
    graphql: {
      Definitions: { searchModalResults: { name: "searchModalResults", sha256Hash: "0".repeat(64) } },
      Request: async () => ({
        data: {
          searchV2: {
            topResultsV2: {
              itemsV2: [
                { item: { data: { uri: "spotify:track:auto_resolved_1", name: "Resolved Track" } } },
              ],
            },
          },
        },
      }),
    },
  });

  const res = await euterpe.execSpotifyTool("batch_create_playlists", {
    playlists: [
      {
        name: "Auto Resolved Playlist",
        tracks: [
          "spotify:track:existing_uri",
          "Artist Name - Track Title",
        ],
      },
    ],
    delay_between_ms: 0,
  });

  assert.equal(res.ok, true);
  assert.equal(res.data.created_count, 1);
  assert.equal(createdPayload.uris.length, 2);
  assert.equal(createdPayload.uris[0], "spotify:track:existing_uri");
  assert.equal(createdPayload.uris[1], "spotify:track:auto_resolved_1");
  assert.equal(res.data.results[0].requested_tracks, 2);
  assert.equal(res.data.results[0].resolved_tracks, 2);
  assert.ok(!fetchCalls.some((u) => u.includes("/search")), "internal search used");
});


/** In-memory PlaylistAPI that records every write. */
function fakePlaylist(uris, extra = {}) {
  let nextUid = 0;
  const row = (uri) => ({ uri, uid: "u" + nextUid++ });
  const state = { rows: uris.map(row), calls: [] };
  const place = (location) => {
    if (location.after === "end") return state.rows.length;
    const { uid } = location.before || location.after;
    const at = state.rows.findIndex((r) => r.uid === uid);
    assert.ok(at >= 0, "anchor must exist");
    return location.before ? at : at + 1;
  };
  state.api = {
    getContents: async (_uri, { offset, limit }) => ({ items: state.rows.slice(offset, offset + limit) }),
    remove: async (_uri, items) => {
      state.calls.push(["remove", items.length]);
      state.rows = state.rows.filter((r) => !items.some((i) => i.uid === r.uid));
    },
    move: async (_uri, items, location) => {
      state.calls.push(["move", items.length]);
      const moving = items.map((i) => state.rows.find((r) => r.uid === i.uid));
      state.rows = state.rows.filter((r) => !moving.includes(r));
      state.rows.splice(place(location), 0, ...moving);
    },
    add: async (_uri, added, location) => {
      state.calls.push(["add", added.length]);
      state.rows.splice(place(location), 0, ...added.map(row));
    },
    ...extra,
  };
  state.uris = () => state.rows.map((r) => r.uri).join(",");
  return state;
}

const replaceWith = (euterpe, uris) =>
  euterpe.execSpotifyTool("replace_playlist_tracks", { playlist_id: "spotify:playlist:p1", uris });

test("replace_playlist_tracks: only touches what changed", async () => {
  for (const [from, to, calls] of [
    ["a,b,c,d", "a,b,c,d", ""],
    ["a,b,c,d", "d,a,b,c", "move,1"],
    ["a,b,c,d", "b,c,d,a", "move,1"],
    ["a,b,c,d", "a,x,c,d", "remove,1,add,1"],
    ["a,b,c,d", "a,b,c,d,e", "add,1"],
    ["a,b,a", "b,a", "remove,1"],
  ]) {
    const pl = fakePlaylist(from.split(","));
    const { euterpe, fetchCalls } = loadExtension({ platform: { PlaylistAPI: pl.api } });
    const res = await replaceWith(euterpe, to.split(","));
    assert.equal(res.ok, true, `${from} -> ${to}: ${res.code}`);
    assert.equal(pl.uris(), to);
    assert.equal(pl.calls.join(","), calls, `${from} -> ${to}`);
    assert.ok(!fetchCalls.some((u) => u.includes("/playlists/")));
  }
});

/** Web API double: PUT reorders with the documented insert_before semantics. */
function fakeWeb(uris) {
  const state = { uris: uris.slice(), calls: [] };
  state.respond = (u, init) => {
    if (!u.includes("/playlists/p1/tracks")) return { status: 404, body: {} };
    const method = (init && init.method) || "GET";
    if (method === "GET") {
      const q = new URL(u).searchParams;
      const offset = Number(q.get("offset"));
      return { body: { items: state.uris.slice(offset, offset + Number(q.get("limit"))).map((uri) => ({ track: { uri } })) } };
    }
    const body = JSON.parse(init.body);
    state.calls.push(method);
    if (method === "DELETE") state.uris = state.uris.filter((x) => !body.tracks.some((t) => t.uri === x));
    if (method === "POST") state.uris.splice(body.position, 0, ...body.uris);
    if (method === "PUT") {
      assert.equal(body.uris, undefined, "must never replace the whole playlist");
      const block = state.uris.splice(body.range_start, body.range_length);
      const at = body.insert_before > body.range_start ? body.insert_before - body.range_length : body.insert_before;
      state.uris.splice(at, 0, ...block);
    }
    return { body: { snapshot_id: "s" } };
  };
  return state;
}

test("replace_playlist_tracks: random edits reach the exact list on both tiers", async () => {
  let seed = 42;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const list = () => Array.from({ length: rnd(9) }, () => "t" + rnd(6));
  for (let i = 0; i < 40; i++) {
    const from = list();
    const to = list();
    const pl = fakePlaylist(from);
    const platform = loadExtension({ platform: { PlaylistAPI: pl.api } });
    assert.equal((await replaceWith(platform.euterpe, to)).ok, true);
    assert.equal(pl.uris(), to.join(","), `platform ${from} -> ${to}`);

    const web = fakeWeb(from);
    const { euterpe } = loadExtension({ throttleTimers: true, apiResponse: web.respond });
    const res = await replaceWith(euterpe, to);
    assert.equal(res.ok, true, res.code);
    assert.equal(web.uris.join(","), to.join(","), `web ${from} -> ${to}`);
  }
});

test("replace_playlist_tracks: a failure midway is reported and a retry finishes it", async () => {
  let failures = 1;
  const pl = fakePlaylist(["a", "b", "c"]);
  const add = pl.api.add;
  pl.api.add = async (...args) => {
    if (failures-- > 0) throw new Error("boom");
    return add(...args);
  };
  const { euterpe } = loadExtension({ platform: { PlaylistAPI: pl.api } });
  const res = await replaceWith(euterpe, ["a", "x", "c"]);
  assert.equal(res.ok, false);
  assert.equal(res.code, "partial_replace");
  assert.equal(res.data.removed, 1);
  assert.equal((await replaceWith(euterpe, ["a", "x", "c"])).ok, true);
  assert.equal(pl.uris(), "a,x,c");
});

test("replace_playlist_tracks: unreadable contents never count as an empty playlist", async () => {
  const pl = fakePlaylist(["a", "b"], { getContents: async () => ({}) });
  const { euterpe } = loadExtension({ platform: { PlaylistAPI: pl.api } });
  assert.equal((await replaceWith(euterpe, ["b", "a"])).ok, false);
  assert.equal(pl.calls.length, 0);
});

test("get_playlist_tracks: reports who added each track and when on both tiers", async () => {
  const items = [
    { uri: "spotify:track:t1", name: "One", addedAt: "2026-12-27T10:00:00Z", addedBy: { username: "bruna" } },
    { uri: "spotify:track:t2", name: "Two" },
  ];
  const platform = loadExtension({ platform: { PlaylistAPI: { getContents: async () => ({ items }) } } });
  const res = await platform.euterpe.execSpotifyTool("get_playlist_tracks", { playlist_id: "p1" });
  assert.equal(res.ok, true, res.code);
  assert.deepEqual([res.data[0].added_by, res.data[0].added_at], ["bruna", "2026-12-27T10:00:00Z"]);
  assert.deepEqual([res.data[1].added_by, res.data[1].added_at], [null, null]);

  const web = loadExtension({
    throttleTimers: true,
    apiResponse: (u) =>
      u.includes("/playlists/p1/tracks")
        ? { body: { items: [{ added_at: "2026-12-27T10:00:00Z", added_by: { id: "bruna" }, track: { uri: "spotify:track:t1", name: "One", artists: [] } }], next: null, total: 1 } }
        : null,
  });
  const viaWeb = await web.euterpe.execSpotifyTool("get_playlist_tracks", { playlist_id: "p1" });
  assert.equal(viaWeb.ok, true, viaWeb.code);
  assert.deepEqual([viaWeb.data[0].added_by, viaWeb.data[0].added_at], ["bruna", "2026-12-27T10:00:00Z"]);
});
