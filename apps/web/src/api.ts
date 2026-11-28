import { prewarmDiscoveryAudio } from "./previewWarmCache";
import { createRequestCache, createSingleFlight } from "./requestMemo";
import type {
  Album,
  Artist,
  AudioMuseSimilarTrack,
  DiscoveryCandidate,
  DiscoveryFeedResponse,
  DiscoveryFeedStatus,
  DiscoveryResponse,
  Health,
  ImportResult,
  IntegrationHealth,
  ListResponse,
  PlayQueueResponse,
  PlaylistDetail,
  PlaylistSummary,
  SearchResults,
  Song,
  StarredResults,
  YouTubeCandidate,
  YouTubeBrowseResponse,
  YouTubeExpandResponse,
  YouTubeRuntime,
} from "./types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const payload = (await response.json()) as { detail?: string };
      if (payload.detail) message = payload.detail;
    } catch {
      // Keep HTTP fallback.
    }
    throw new Error(message);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const LIBRARY_CACHE_MS = 2 * 60 * 1000;
const ALBUM_DETAIL_CACHE_MS = 10 * 60 * 1000;
const PREVIEW_CACHE_MS = 15 * 60 * 1000;

const COVER_MEDIA_ORIGIN =
  typeof window !== "undefined" && window.location.port === "5173"
    ? `${window.location.protocol}//${window.location.hostname === "localhost" ? "127.0.0.1" : window.location.hostname}:8787`
    : "";

// Owners: bounded API memo for library/search metadata; route navigation may
// still retain its own view-local copy without causing a second HTTP request.
const albumCache = createRequestCache<string, ListResponse<Album>>(LIBRARY_CACHE_MS, 32);
const albumDetailCache = createRequestCache<string, Album>(ALBUM_DETAIL_CACHE_MS, 128);
const artistsCache = createRequestCache<string, ListResponse<Artist>>(LIBRARY_CACHE_MS, 1);
const youtubeSearchCache = createRequestCache<string, ListResponse<YouTubeCandidate>>(PREVIEW_CACHE_MS, 128);
const youtubeBrowseCache = createRequestCache<string, YouTubeBrowseResponse>(5 * 60_000, 50);
const starredCache = createRequestCache<string, StarredResults>(0, 1);
const discoveryFeedFlight = createSingleFlight<number, DiscoveryFeedResponse>();
function mediaCoverUrl(coverId?: string, size = 300): string {
  return coverId
    ? `${COVER_MEDIA_ORIGIN}/api/media/cover/${encodeURIComponent(coverId)}?size=${size}`
    : "";
}

function albumCacheKey(type: string, size: number, offset: number): string {
  return `${type}:${size}:${offset}`;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function loadAlbumDetailCached(id: string): Promise<Album> {
  const encoded = encodeURIComponent(id);
  return albumDetailCache.get(id, () => request<Album>(`/api/albums/${encoded}`)
    .catch(async () => {
      // Preserve the one short Navidrome retry; all concurrent callers share
      // the complete retry chain rather than multiplying provider requests.
      await sleep(140);
      return request<Album>(`/api/albums/${encoded}`);
    }));
}

function loadAlbumsCached(type = "newest", size = 80, offset = 0): Promise<ListResponse<Album>> {
  const key = albumCacheKey(type, size, offset);
  return albumCache.get(key, () => request<ListResponse<Album>>(
    `/api/library/albums?type=${encodeURIComponent(type)}&size=${size}&offset=${offset}`,
  ));
}

function loadArtistsCached(): Promise<ListResponse<Artist>> {
  return artistsCache.get("library", () => request<ListResponse<Artist>>("/api/library/artists"));
}

function youtubeBrowseCached(query: string, limit: number): Promise<YouTubeBrowseResponse> {
  const clean = query.trim();
  const safeLimit = Math.max(1, Math.min(30, limit));
  const key = `${clean.toLowerCase()}: ${safeLimit}`;
  return youtubeBrowseCache.get(key, () => request<YouTubeBrowseResponse>("/api/imports/youtube/browse", {
    method: "POST", body: JSON.stringify({ query: clean, limit: safeLimit }),
  }));
}
function youtubeKey(artist: string, title: string, isrc: string | undefined, limit: number): string {
  return `${artist.trim().toLocaleLowerCase()}\n${title.trim().toLocaleLowerCase()}\n${isrc ?? ""}\n${limit}`;
}

function youtubeSearchCached(
  artist: string,
  title: string,
  isrc?: string,
  limit = 8,
): Promise<ListResponse<YouTubeCandidate>> {
  const safeLimit = Math.max(1, Math.min(8, limit));
  const key = youtubeKey(artist, title, isrc, safeLimit);
  return youtubeSearchCache.get(key, () => request<ListResponse<YouTubeCandidate>>("/api/imports/youtube/search", {
    method: "POST",
    body: JSON.stringify({ artist, title, isrc, limit: safeLimit }),
  }));
}
async function prewarmYoutubePreviews(
  candidates: Array<Pick<DiscoveryCandidate, "artist" | "title">>,
  concurrency = 2,
): Promise<void> {
  const unique = new Map<string, Pick<DiscoveryCandidate, "artist" | "title">>();
  for (const candidate of candidates) {
    const key = `${candidate.artist.trim().toLocaleLowerCase()}\n${candidate.title.trim().toLocaleLowerCase()}`;
    if (!unique.has(key)) unique.set(key, candidate);
  }

  const queue = [...unique.values()];
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(3, concurrency, queue.length || 1));

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < queue.length) {
      const index = cursor;
      cursor += 1;
      const candidate = queue[index];
      if (!candidate) return;
      await youtubeSearchCached(candidate.artist, candidate.title, undefined, 1).catch(() => undefined);
      await sleep(120);
    }
  });

  await Promise.all(workers);
}


// A slow Navidrome queue write must never let multiple snapshots compete
// with streaming. Only the most recent pending snapshot is retained.
type QueueSnapshot = { ids: string[]; current: string | null; position: number };
let queuedSnapshot: QueueSnapshot | null = null;
let activeQueueSave: Promise<void> | null = null;
function coalescedQueueSave(ids: string[], current: string | null, position: number): Promise<{ ok: boolean }> {
  queuedSnapshot = { ids: [...ids], current, position };
  if (!activeQueueSave) {
    activeQueueSave = (async () => {
      let error: unknown = null;
      while (queuedSnapshot) {
        const snapshot = queuedSnapshot;
        queuedSnapshot = null;
        try {
          await request<{ ok: boolean }>("/api/player/queue", {
            method: "PUT",
            body: JSON.stringify(snapshot),
          });
          error = null;
        } catch (caught) {
          error = caught;
        }
      }
      if (error) throw error;
    })().finally(() => { activeQueueSave = null; });
  }
  return activeQueueSave.then(() => ({ ok: true }));
}

export const api = {
  // Health checks must not silently start two heavy library-index queries
  // alongside Home's essential shuffle and album calls.
  health: () => request<Health>("/api/health"),
  navidromeHealth: () => request<IntegrationHealth>("/api/integrations/navidrome/health"),
  audiomuseHealth: () => request<IntegrationHealth>("/api/integrations/audiomuse/health"),

  albums: (type = "newest", size = 80, offset = 0) => loadAlbumsCached(type, size, offset),
  artists: () => loadArtistsCached(),
  randomSongs: (size = 50) => request<ListResponse<Song>>(`/api/library/random?size=${size}`),
  genreSongs: (genre: string, count = 40) => request<ListResponse<Song>>(
    `/api/library/genres/${encodeURIComponent(genre)}/songs?count=${Math.max(1, Math.min(100, count))}`,
  ),
  recentSongs: (size = 24) => request<ListResponse<Song>>(`/api/library/recent-tracks?size=${size}`, { cache: "no-store" }),
  album: (id: string) => loadAlbumDetailCached(id),
  artist: (id: string) => request<Artist>(`/api/artists/${encodeURIComponent(id)}`),
  song: (id: string) => request<Song>(`/api/songs/${encodeURIComponent(id)}`),
  search: (query: string, count = 40) => request<SearchResults>(`/api/search?q=${encodeURIComponent(query)}&count=${count}`),
  starred: () => starredCache.get("all", () => request<StarredResults>("/api/starred")),
  setStarred: async (id: string, starred: boolean) => {
    const result = await request<{ ok: boolean }>("/api/starred", {
      method: "PUT", body: JSON.stringify({ id, starred }),
    });
    starredCache.invalidate("all");
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("waxloom-starred-changed", { detail: { id, starred } }));
    return result;
  },
  scrobble: (id: string, submission: boolean) => request<{ ok: boolean }>("/api/scrobble", {
    method: "POST",
    body: JSON.stringify({ id, submission }),
  }),

  playlists: () => request<ListResponse<PlaylistSummary>>("/api/playlists"),
  playlist: (id: string) => request<PlaylistDetail>(`/api/playlists/${encodeURIComponent(id)}`),
  createPlaylist: (name: string, songIds: string[] = []) => request<{ ok: boolean; playlist?: PlaylistSummary }>("/api/playlists", {
    method: "POST",
    body: JSON.stringify({ name, song_ids: songIds }),
  }),
  updatePlaylist: (
    id: string,
    payload: {
      name?: string;
      comment?: string;
      public?: boolean;
      song_ids_to_add?: string[];
      song_indexes_to_remove?: number[];
    },
  ) => request<{ ok: boolean }>(`/api/playlists/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  }),
  deletePlaylist: (id: string) => request<{ ok: boolean }>(`/api/playlists/${encodeURIComponent(id)}`, { method: "DELETE" }),

  playQueue: () => request<PlayQueueResponse>("/api/player/queue"),
  savePlayQueue: (ids: string[], current: string | null, position = 0) =>
    coalescedQueueSave(ids, current, position),

  localSimilar: (songId: string, count = 40) => request<ListResponse<AudioMuseSimilarTrack> & { source?: "audiomuse" | "library_fallback" }>(
    `/api/discovery/local-similar/${encodeURIComponent(songId)}?count=${count}`,
  ),
  discover: (seedSongIds: string[], undergroundWeight = 0.75, resultCount = 50) => request<DiscoveryResponse>("/api/discovery/external", {
    method: "POST",
    body: JSON.stringify({
      seed_song_ids: seedSongIds,
      underground_weight: undergroundWeight,
      result_count: resultCount,
    }),
  }),
  prefetchDiscoveryAudio: prewarmDiscoveryAudio,
  discoveryFeed: (page = 0) => {
    const index = Math.max(0, Math.floor(page));
    return discoveryFeedFlight.get(index, () => request<DiscoveryFeedResponse>(`/api/discovery/feed?page=${index}`));
  },
  discoveryFeedStatus: () => request<DiscoveryFeedStatus>("/api/discovery/feed/status"),
  refreshDiscoveryFeed: () => request<{ accepted: boolean } & DiscoveryFeedStatus>("/api/discovery/feed/refresh", { method: "POST" })
    .then((result) => {
      if (result.accepted) discoveryFeedFlight.invalidate();
      return result;
    }),
  discoveryFeedback: (candidate: DiscoveryCandidate, value: -1 | 0 | 1) => request<{ ok: boolean; likes: number; dislikes: number; total: number }>("/api/discovery/feedback", {
    method: "POST",
    body: JSON.stringify({
      recording_mbid: candidate.recording_mbid,
      artist: candidate.artist,
      title: candidate.title,
      tags: candidate.tags ?? [],
      value,
    }),
  }),

  discoveryTrackFeedback: (
    recordingMbid: string, artist: string, title: string,
    value: -1 | 0 | 1, tags: string[] = [],
  ) => request<{ ok: boolean; likes: number; dislikes: number; total: number }>("/api/discovery/feedback", {
    method: "POST",
    body: JSON.stringify({ recording_mbid: recordingMbid, artist, title, tags, value }),
  }),

  youtubeRuntime: () => request<YouTubeRuntime>("/api/imports/youtube/runtime"),
  youtubeBrowse: (query: string, limit = 20) => youtubeBrowseCached(query, limit),
  youtubeCollections: (query: string, limit = 8) => request<{ items: import("./types").YouTubeBrowseCollection[]; count: number }>("/api/imports/youtube/collections", {
    method: "POST", body: JSON.stringify({ query, limit }),
  }),
  youtubeChannels: (query: string, limit = 4) => request<{items: import("./types").YouTubeBrowseChannel[]; count: number}>("/api/imports/youtube/channels", {
    method: "POST", body: JSON.stringify({ query, limit }),
  }),
  youtubeChannelPlaylists: (channelId: string, limit = 20) => request<{items: import("./types").YouTubeBrowseCollection[]; count: number}>("/api/imports/youtube/channel-playlists", {
    method: "POST", body: JSON.stringify({ channel_id: channelId, limit }),
  }),
  youtubeExpand: (url: string, limit = 80) => request<YouTubeExpandResponse>("/api/imports/youtube/expand", {
    method: "POST", body: JSON.stringify({ url, limit }),
  }),
  youtubePreview: (url: string) => request<{ preview_url: string; duration?: number }>("/api/imports/youtube/preview", {
    method: "POST", body: JSON.stringify({ url }),
  }),
  youtubeSearch: (artist: string, title: string, isrc?: string, limit = 8) => youtubeSearchCached(artist, title, isrc, limit),
  prefetchYoutubePreview: (artist: string, title: string) => {
    void youtubeSearchCached(artist, title, undefined, 1).catch(() => undefined);
  },
  prewarmYoutubePreviews,
  youtubeImport: (
    artist: string,
    title: string,
    sourceUrl: string,
    playlistId: string | null,
    authorized: boolean,
  ) => request<ImportResult>("/api/imports/youtube", {
    method: "POST",
    body: JSON.stringify({
      artist,
      title,
      source_url: sourceUrl,
      playlist_id: playlistId,
      authorized,
    }),
  }),
  scanStatus: () => request<Record<string, unknown>>("/api/imports/scan-status"),

  // The client retains track identity across Home Screen app suspensions, but
  // Discovery recommendations rotate every 20 minutes. Send identity metadata
  // so the API can rebuild a *missing* preview without accepting arbitrary URLs.
  previewStreamUrl: (id: string, artist: string, title: string) =>
    `/api/discovery/previews/${encodeURIComponent(id)}?${new URLSearchParams({ artist, title })}`,
  streamUrl: (songId: string) => `/api/media/stream/${encodeURIComponent(songId)}`,
  coverUrl: (coverId?: string, size = 300) => mediaCoverUrl(coverId, size),
};
