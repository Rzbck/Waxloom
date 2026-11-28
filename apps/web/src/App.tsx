import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "./api";
import { albumDisplayInfo, knownMusicValue } from "./albumDisplay";
import { DiscoveryView } from "./DiscoveryView";
import { ImportsView } from "./ImportsView";
import { MobileNavigation } from "./MobileNavigation";
import { AlbumCoverGrid, FavoriteTrackGrid, LibraryGridSkeleton } from "./LibraryGrids";
import { CoverArtwork } from "./CoverArtwork";
import { catalogSnapshot } from "./catalogSnapshot";
import { VinylSongs } from "./VinylSongs";
import { VinylArtists, VinylPlaylists } from "./VinylEntities";
import { DownloadTray } from "./downloadQueue";
import { usePlayer } from "./Player";
import { useMusicNavigation, routeHash } from "./musicNavigation";
import type { MusicRoute, ImportLocation } from "./musicNavigation";
import type {
  Album,
  Artist,
  DiscoveryCandidate,
  Health,
  ImportResult,
  IntegrationHealth,
  PlaylistDetail,
  PlaylistSummary,
  SearchResults,
  Song,
  StarredResults,
  View,
} from "./types";

function formatDuration(totalSeconds?: number): string {
  if (!totalSeconds || totalSeconds < 0) return "—";
  const rounded = Math.round(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function statusLabel(status?: string): string {
  if (status === "ok") return "Connected";
  if (status === "configured") return "Configured";
  if (status === "not_configured") return "Not configured";
  if (status === "unavailable") return "Unavailable";
  return "Checking…";
}

type SongTableProps = {
  songs: Song[];
  starOverrides: Record<string, boolean>;
  onToggleStar: (song: Song) => void;
  onAddPlaylist: (song: Song) => void;
  onRemove?: (index: number) => void;
  ordered?: boolean;
};

/* One artwork-led track presentation on phone and desktop; no legacy tables. */
function SongTable(props: SongTableProps) {
  return <VinylSongs {...props} />;
}


export default function App() {
  const player = usePlayer();
  const navigation = useMusicNavigation();
  const { route, push, back, forward, canBack, canForward } = navigation;
  const view = route.view;
  const routeKey = routeHash(route);
  const [health, setHealth] = useState<Health | null>(null);
  const [navidromeHealth, setNavidromeHealth] = useState<IntegrationHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [shuffling, setShuffling] = useState(false);
  // Ready random queue lives off-screen. A user's Shuffle never waits for
  // a fresh Navidrome request once Home has loaded its first suggestions.
  const randomPoolRef = useRef<Song[]>([]);
  const randomRequestRef = useRef<Promise<Song[]> | null>(null);
  const shuffleTimerRef = useRef<number | null>(null);
  const shufflePendingRef = useRef(false);
  const [recentSongs, setRecentSongs] = useState<Song[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [albumMode, setAlbumMode] = useState("newest");
  const [albumsHaveMore, setAlbumsHaveMore] = useState(false);
  const [albumPageLoading, setAlbumPageLoading] = useState(false);
  const [albumListRevision, setAlbumListRevision] = useState(0);
  const albumsEpochRef = useRef(0);
  const albumsOffsetRef = useRef(0);
  const albumsModeRef = useRef("newest");
  const albumsLoadingRef = useRef(false);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [artistsLoading, setArtistsLoading] = useState(false);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [favorites, setFavorites] = useState<StarredResults | null>(null);
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  const [selectedAlbum, setSelectedAlbum] = useState<Album | null>(null);
  const [albumDetailPending, setAlbumDetailPending] = useState(false);
  const [albumDetailError, setAlbumDetailError] = useState<string | null>(null);
  const albumOpenEpochRef = useRef(0);
  const [selectedArtist, setSelectedArtist] = useState<Artist | null>(null);
  const [selectedPlaylist, setSelectedPlaylist] = useState<PlaylistDetail | null>(null);
  const [playlistSongTarget, setPlaylistSongTarget] = useState<Song | null>(null);
  const [starOverrides, setStarOverrides] = useState<Record<string, boolean>>({});
  const [importTarget, setImportTarget] = useState<DiscoveryCandidate | null>(null);
  const [importsMounted, setImportsMounted] = useState(view === "imports");
  const [discoveryMounted, setDiscoveryMounted] = useState(view === "discovery");
  const albumCacheRef = useRef(new Map<string, Album>());
  const artistCacheRef = useRef(new Map<string, Artist>());
  const playlistCacheRef = useRef(new Map<string, PlaylistDetail>());
  const searchCacheRef = useRef(new Map<string, SearchResults>());
  const routeRequestRef = useRef(0);
  useEffect(() => {
    if (view === "imports") setImportsMounted(true);
    if (view === "discovery") setDiscoveryMounted(true);
  }, [view]);

  // One route restoration path for clicks, browser Back/Forward, native iOS
  // Safari edge swipes, and direct bookmarked #/album or #/artist links.
  useEffect(() => {
    const epoch = ++routeRequestRef.current;
    albumOpenEpochRef.current += 1;
    setAlbumDetailPending(false);
    setAlbumDetailError(null);
    setSelectedAlbum(null);
    setSelectedArtist(null);
    setSelectedPlaylist(null);
    setError(null);
    setNotice(null);
    setMobileMenuOpen(false);
    const item = route.detail;
    if (item?.kind === "album") {
      const album = albumCacheRef.current.get(item.id) ?? null;
      setSelectedAlbum(album);
      const complete = Boolean(album?.song);
      setAlbumDetailPending(!complete);
      if (!complete) {
        void api.album(item.id).then((detail) => {
          albumCacheRef.current.set(item.id, detail);
          if (epoch === routeRequestRef.current) {
            setSelectedAlbum(detail); setAlbumDetailPending(false);
          }
        }).catch((caught) => {
          if (epoch === routeRequestRef.current) {
            setAlbumDetailPending(false);
            setAlbumDetailError(caught instanceof Error ? caught.message : "Album unavailable.");
          }
        });
      }
    } else if (item?.kind === "artist") {
      const cached = artistCacheRef.current.get(item.id);
      if (cached) setSelectedArtist(cached);
      if (!cached?.album) void api.artist(item.id).then((detail) => {
        artistCacheRef.current.set(item.id, detail);
        if (epoch === routeRequestRef.current) setSelectedArtist(detail);
      }).catch((caught) => {
        if (epoch === routeRequestRef.current) setError(caught instanceof Error ? caught.message : "Artist unavailable.");
      });
    } else if (item?.kind === "playlist") {
      const cached = playlistCacheRef.current.get(item.id);
      if (cached) setSelectedPlaylist(cached);
      if (!cached?.entry) void api.playlist(item.id).then((detail) => {
        playlistCacheRef.current.set(item.id, detail);
        if (epoch === routeRequestRef.current) setSelectedPlaylist(detail);
      }).catch((caught) => {
        if (epoch === routeRequestRef.current) setError(caught instanceof Error ? caught.message : "Playlist unavailable.");
      });
    }
    if (route.view === "search") {
      const query = route.query ?? "";
      setSearchQuery(query);
      setSearchInput(query);
      const cached = searchCacheRef.current.get(query);
      setSearchResults(cached ?? null);
      if (query && !cached) void api.search(query, 60).then((result) => {
        searchCacheRef.current.set(query, result);
        if (epoch === routeRequestRef.current) setSearchResults(result);
      }).catch((caught) => {
        if (epoch === routeRequestRef.current) setError(caught instanceof Error ? caught.message : "Search failed.");
      });
    }
    if (route.view === "albums" && albums.length === 0) void loadAlbums("newest");
    if (route.view === "artists" && artists.length === 0) void loadArtists();
    if (route.view === "playlists" && playlists.length === 0) void loadPlaylists();
    if (route.view === "favorites") void loadFavorites();
  // Route changes are the only triggers. Listing state is managed by the existing
  // cached list loaders and must NOT retrigger this effect when arrays update.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);


  useEffect(() => {
    void api.health().then(setHealth).catch(() => setHealth(null));
    void api
      .navidromeHealth()
      .then(setNavidromeHealth)
      .catch(() => setNavidromeHealth({ status: "unavailable", message: "Navidrome health check failed." }));
    void loadHome();
    void loadPlaylists(false);
    return () => {
      if (shuffleTimerRef.current !== null) window.clearTimeout(shuffleTimerRef.current);
    };
  }, []);

  // External imports (Shazam/Waxloom) refresh automatically on desktop and phone.
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void api.recentSongs(24)
        .then((res) => { if (active) setRecentSongs(res.items); })
        .catch(() => { /* Album view remains usable if read-only index is absent. */ });
    };
    refresh();
    const ticker = window.setInterval(refresh, 45_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(ticker);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  async function run<T>(work: () => Promise<T>, apply: (value: T) => void) {
    setLoading(true);
    setError(null);
    try {
      apply(await work());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unexpected error.");
    } finally {
      setLoading(false);
    }
  }

  function requestRandomPool(): Promise<Song[]> {
    if (randomRequestRef.current) return randomRequestRef.current;
    // A single request is shared by app startup, shuffle and background refill.
    const job = api.randomSongs(40)
      .then((payload) => {
        const songs = payload.items.filter((item) => Boolean(item.id));
        if (songs.length > 0) randomPoolRef.current = songs;
        return songs;
      })
      .finally(() => {
        if (randomRequestRef.current === job) randomRequestRef.current = null;
      });
    randomRequestRef.current = job;
    return job;
  }

  function loadHome() {
    // Independent sections: a slow album query must not freeze the Shuffle
    // button or hide the already available random tracks.
    // Home is one song collection. Prewarm Shuffle without a duplicate list.
    void requestRandomPool().catch(() => undefined);
  }

  async function shuffleSomething() {
    if (shufflePendingRef.current) return;
    shufflePendingRef.current = true;
    setError(null);
    const available = randomPoolRef.current;
    // This fast path needs NO await, no global loading spinner and no network.
    if (!available.length) setShuffling(true);
    try {
      const songs = available.length ? available : await requestRandomPool();
      if (songs.length === 0) {
        setError("Navidrome returned no random tracks.");
        return;
      }
      let index = Math.floor(Math.random() * songs.length);
      if (songs.length > 1 && songs[index]?.id === player.currentSong?.id) {
        index = (index + 1) % songs.length;
      }
      performance.mark("waxloom-shuffle-click");
      player.playSongs(songs, index, { shuffled: true });
      // Refill only AFTER the audio start has had bandwidth priority.
      // Repeated quick taps still play instantly from the existing pool.
      if (shuffleTimerRef.current !== null) window.clearTimeout(shuffleTimerRef.current);
      shuffleTimerRef.current = window.setTimeout(() => {
        shuffleTimerRef.current = null;
        void requestRandomPool().catch(() => undefined);
      }, 2200);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not shuffle the library.");
    } finally {
      shufflePendingRef.current = false;
      setShuffling(false);
    }
  }

  // Server-side Navidrome pagination, no artificial shelves of 40 albums.
  // Only one 80-record request at a time; ignore responses from an old filter.
  async function loadAlbums(mode = albumsModeRef.current) {
    const epoch = ++albumsEpochRef.current;
    albumsModeRef.current = mode;
    setAlbumListRevision((value) => value + 1);
    albumsOffsetRef.current = 0;
    albumsLoadingRef.current = true;
    setAlbumMode(mode);
    const snapshot = catalogSnapshot.albums(mode);
    setAlbums(snapshot ?? []);
    setAlbumsHaveMore((snapshot?.length ?? 0) === 80);
    setAlbumPageLoading(true);
    setError(null);
    try {
      const result = await api.albums(mode, 80, 0);
      if (epoch !== albumsEpochRef.current) return;
      setAlbums(result.items);
      catalogSnapshot.saveAlbums(mode, result.items);
      albumsOffsetRef.current = result.items.length;
      setAlbumsHaveMore(result.items.length === 80);
    } catch (caught) {
      if (epoch === albumsEpochRef.current)
        setError(caught instanceof Error ? caught.message : "Could not load albums.");
    } finally {
      if (epoch === albumsEpochRef.current) {
        albumsLoadingRef.current = false;
        setAlbumPageLoading(false);
      }
    }
  }

  async function loadNextAlbums() {
    if (albumsLoadingRef.current || !albumsOffsetRef.current) return;
    const epoch = albumsEpochRef.current;
    const mode = albumsModeRef.current;
    const offset = albumsOffsetRef.current;
    albumsLoadingRef.current = true;
    setAlbumPageLoading(true);
    try {
      const result = await api.albums(mode, 80, offset);
      if (epoch !== albumsEpochRef.current) return;
      setAlbums((previous) => {
        const known = new Set(previous.map((album) => album.id));
        return [...previous, ...result.items.filter((album) => !known.has(album.id))];
      });
      albumsOffsetRef.current += result.items.length;
      setAlbumsHaveMore(result.items.length === 80);
    } catch (caught) {
      if (epoch === albumsEpochRef.current) {
        setAlbumsHaveMore(false);
        setError(caught instanceof Error ? caught.message : "Could not load more albums. Refresh to retry.");
      }
    } finally {
      if (epoch === albumsEpochRef.current) {
        albumsLoadingRef.current = false;
        setAlbumPageLoading(false);
      }
    }
  }

  async function loadArtists() {
    const snapshot = catalogSnapshot.artists();
    if (snapshot) setArtists(snapshot);
    setArtistsLoading(true);
    try {
      const payload = await api.artists();
      setArtists(payload.items);
      catalogSnapshot.saveArtists(payload.items);
    } catch (caught) {
      if (!snapshot) setError(caught instanceof Error ? caught.message : "Could not load artists.");
    } finally {
      setArtistsLoading(false);
    }
  }

  async function loadPlaylists(showLoading = true) {
    if (showLoading) setLoading(true);
    try {
      const payload = await api.playlists();
      setPlaylists(payload.items);
    } catch (caught) {
      if (showLoading) setError(caught instanceof Error ? caught.message : "Could not load playlists.");
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    const changed = (event: Event) => {
      const { id, starred } = (event as CustomEvent<{ id: string; starred: boolean }>).detail;
      setStarOverrides(state => ({ ...state, [id]: starred }));
      if (view === "favorites") void loadFavorites();
    };
    window.addEventListener("waxloom-starred-changed", changed);
    return () => window.removeEventListener("waxloom-starred-changed", changed);
  }, [view]);

  async function loadFavorites() {
    await run(api.starred, setFavorites);
  }

  function openAlbum(summary: Album) {
    const known = albumCacheRef.current.get(summary.id);
    albumCacheRef.current.set(summary.id, known?.song?.length ? known : summary);
    const next: MusicRoute = { view: "albums", detail: { kind: "album", id: summary.id } };
    if (routeHash(route) === routeHash(next)) {
      // Retry a previously unavailable album without creating a duplicate
      // Back entry. The normal route effect handles initial opens.
      const epoch = ++albumOpenEpochRef.current;
      setAlbumDetailError(null);
      setAlbumDetailPending(true);
      void api.album(summary.id).then((result) => {
        albumCacheRef.current.set(summary.id, result);
        if (epoch === albumOpenEpochRef.current) setSelectedAlbum(result);
      }).catch((caught) => {
        if (epoch === albumOpenEpochRef.current)
          setAlbumDetailError(caught instanceof Error ? caught.message : "Album unavailable.");
      }).finally(() => {
        if (epoch === albumOpenEpochRef.current) setAlbumDetailPending(false);
      });
    } else push(next);
  }

  async function playAlbum(summary: Album) {
    try {
      const detail = await api.album(summary.id);
      player.playSongs(detail.song ?? [], 0, { ordered: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not play album.");
    }
  }

  function openArtist(summary: Artist) {
    const saved = artistCacheRef.current.get(summary.id);
    if (!saved?.album) artistCacheRef.current.set(summary.id, summary);
    push({ view: "artists", detail: { kind: "artist", id: summary.id } });
  }

  function openPlaylist(summary: PlaylistSummary) {
    push({ view: "playlists", detail: { kind: "playlist", id: summary.id } });
  }

  async function toggleStar(item: { id: string; starred?: string }) {
    const current = starOverrides[item.id] ?? Boolean(item.starred);
    const next = !current;
    setStarOverrides((state) => ({ ...state, [item.id]: next }));
    try {
      await api.setStarred(item.id, next);
    } catch (caught) {
      setStarOverrides((state) => ({ ...state, [item.id]: current }));
      setError(caught instanceof Error ? caught.message : "Could not update favorite.");
    }
  }

  function submitSearch(event?: FormEvent) {
    event?.preventDefault();
    const query = searchInput.trim();
    if (!query) return;
    push({ view: "search", query });
  }

  async function createPlaylist() {
    const name = window.prompt("New playlist name:")?.trim();
    if (!name) return;
    try {
      await api.createPlaylist(name);
      await loadPlaylists(false);
      setNotice(`Playlist “${name}” created.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create playlist.");
    }
  }

  async function renamePlaylist() {
    if (!selectedPlaylist) return;
    const name = window.prompt("Rename playlist:", selectedPlaylist.name)?.trim();
    if (!name || name === selectedPlaylist.name) return;
    try {
      await api.updatePlaylist(selectedPlaylist.id, { name });
      const refreshed = await api.playlist(selectedPlaylist.id);
      setSelectedPlaylist(refreshed);
      await loadPlaylists(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rename playlist.");
    }
  }

  async function deleteCurrentPlaylist() {
    if (!selectedPlaylist) return;
    if (!window.confirm(`Delete playlist “${selectedPlaylist.name}”?`)) return;
    try {
      await api.deletePlaylist(selectedPlaylist.id);
      setSelectedPlaylist(null);
      await loadPlaylists(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete playlist.");
    }
  }

  async function removePlaylistSong(index: number) {
    if (!selectedPlaylist) return;
    try {
      await api.updatePlaylist(selectedPlaylist.id, { song_indexes_to_remove: [index] });
      setSelectedPlaylist(await api.playlist(selectedPlaylist.id));
      await loadPlaylists(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove track from playlist.");
    }
  }

  async function addTargetToPlaylist(playlist: PlaylistSummary) {
    if (!playlistSongTarget) return;
    try {
      await api.updatePlaylist(playlist.id, { song_ids_to_add: [playlistSongTarget.id] });
      setNotice(`Added “${playlistSongTarget.title ?? "track"}” to “${playlist.name}”.`);
      setPlaylistSongTarget(null);
      await loadPlaylists(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add track to playlist.");
    }
  }

  function navigate(next: View) {
    push({ view: next, ...(next === "imports" ? { importLocation: { kind: "search" } as ImportLocation } : {}) });
  }

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);
  const navItems: Array<{ id: View; label: string }> = [
    { id: "home", label: "Library" },
    { id: "albums", label: "Albums" },
    { id: "artists", label: "Artists" },
    { id: "playlists", label: "Playlists" },
    { id: "favorites", label: "Favorites" },
    { id: "discovery", label: "Discovery" },
    { id: "imports", label: "Imports" },
  ];

  const title = useMemo(() => {
    if (view === "home") return "Library";
    if (view === "search") return searchQuery ? `Search: ${searchQuery}` : "Search";
    return navItems.find((item) => item.id === view)?.label ?? "Waxloom";
  }, [view, searchQuery]);

  const selectedAlbumInfo = selectedAlbum ? albumDisplayInfo(selectedAlbum, selectedAlbum.song?.[0]) : null;

  function renderAlbumGrid(items: Album[], libraryPaging = false) {
    return (
      <AlbumCoverGrid albums={items} trackHints={recentSongs}
        identity={libraryPaging ? `library-${albumMode}-${albumListRevision}` : `albums-${items[0]?.id ?? "none"}`}
        onOpenAlbum={(album) => void openAlbum(album)}
        onPlayAlbum={(album) => void playAlbum(album)}
        {...(libraryPaging ? {
          onEndReached: () => void loadNextAlbums(),
          hasMore: albumsHaveMore,
          loadingMore: albumPageLoading,
        } : {})}
      />
    );
  }

  function handleDiscoveryImport(candidate: DiscoveryCandidate) {
    setImportTarget(candidate);
    push({ view: "imports", importLocation: { kind: "search" } });
  }

  function handleImported(result: ImportResult) {
    void loadPlaylists(false);
    void loadHome();
    if (result.status === "imported") {
      setNotice("Track imported, indexed by Navidrome and ready in Waxloom.");
    } else if (result.status === "already_local") {
      setNotice("That track was already in your library; the existing copy was reused.");
    } else {
      setNotice("Track downloaded. Navidrome is still indexing it; refresh the library shortly.");
    }
  }

  return (
    <main className={`app-shell console-shell ${player.currentSong || player.currentPreview ? "app-shell-with-player" : ""} ${view === "discovery" ? "app-shell-discovery" : ""} ${view === "home" ? "app-shell-home" : ""} ${view === "imports" ? "app-shell-imports" : ""}`}>
      <aside className="sidebar">
        <div className="brand"><span className="console-brand-mark" aria-hidden="true">◎</span> WAXLOOM<span className="console-brand-sub"> / MUSIC</span></div>
        <nav aria-label="Waxloom sections">
          {navItems.map((item) => (
            <button
              className={`nav-item ${view === item.id ? "nav-item-active" : ""}`}
              key={item.id}
              data-console-section={item.id}
              type="button"
              onClick={() => { navigate(item.id); setMobileMenuOpen(false); }}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <button className="mobile-menu-toggle" type="button" aria-label="Open navigation menu" aria-expanded={mobileMenuOpen} onClick={() => setMobileMenuOpen((open) => !open)}>☰ Menu</button>
        <div className="sidebar-status">
          <span className={navidromeHealth?.status === "ok" ? "dot dot-on" : "dot"} />
          <div>
            <strong>Navidrome</strong>
            <small>{statusLabel(navidromeHealth?.status)}</small>
          </div>
        </div>
      </aside>

      <MobileNavigation
        open={mobileMenuOpen}
        current={view}
        items={navItems}
        onClose={closeMobileMenu}
        onNavigate={(id) => { navigate(id); closeMobileMenu(); }}
      />
      <section className="content">
        <div className="console-content-header">
        <nav className="waxloom-history-controls" aria-label="Navigation history">
          <button type="button" aria-label="Back to previous screen"
            title="Back · Alt+Left" disabled={!canBack}
            onClick={back}>←</button>
          <button type="button" aria-label="Forward to next screen"
            title="Forward · Alt+Right" disabled={!canForward}
            onClick={forward}>→</button>
        </nav>
        <header className="topbar">
          <div className="topbar-title">
            <p className="eyebrow">Self-hosted music workspace</p>
            <h1>{title}</h1>
          </div>
          <form className="global-search" onSubmit={(event) => void submitSearch(event)}>
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search artists, albums, tracks…"
              aria-label="Search library"
            />
            <button type="submit">Search</button>
          </form>
          <div className={`status-pill ${health?.status === "ok" ? "status-pill-ok" : ""}`}>
            {health?.status === "ok" ? `API · v${health.version}` : "API offline"}
          </div>
        </header>
        </div>

        {error && (
          <div className="state-card state-card-error global-state">
            <strong>Waxloom error</strong>
            <span>{error}</span>
            <button className="mini-action" type="button" onClick={() => setError(null)}>×</button>
          </div>
        )}
        {notice && (
          <div className="state-card state-card-success global-state">
            <span>{notice}</span>
            <button className="mini-action" type="button" onClick={() => setNotice(null)}>×</button>
          </div>
        )}
        {loading && <div className="loading-line" />}

        {view === "home" && (
          <div className="workspace-stack">
            <section className="home-quickbar" aria-label="Quick music actions">
              <button className="primary-action" type="button" onClick={() => void shuffleSomething()} disabled={shuffling}>⤨ Shuffle</button>
              <button className="secondary-action" type="button" onClick={() => navigate("discovery")}>✦ Discover</button>
              <span className="home-quickbar-status" title="Integration details are available in the status indicator above">
                <span className={navidromeHealth?.status === "ok" ? "dot dot-on" : "dot"} />
                {navidromeHealth?.status === "ok" ? "Library online" : "Library unavailable"}
              </span>
            </section>
            <div className="waxloom-home-desktop console-unified-home">
              <section className="waxloom-home-tracks-main">
                <div className="section-toolbar">
                  <div><p className="eyebrow">Just arrived</p><h2>Fresh tracks</h2>
                    <p className="muted">Choose a song, then let Autoplay keep the music going.</p>
                  </div>
                  <button className="secondary-action" type="button"
                    onClick={() => void api.recentSongs(24).then((res) => setRecentSongs(res.items)).catch(() => undefined)}>
                    Refresh
                  </button>
                </div>
                {recentSongs.length > 0
                  ? <SongTable songs={recentSongs} ordered starOverrides={starOverrides}
                      onToggleStar={(song) => void toggleStar(song)} onAddPlaylist={setPlaylistSongTarget} />
                  : <p className="muted">Recently imported music will appear here.</p>}
                <button className="secondary-action console-explore" type="button" onClick={() => navigate("albums")}>Explore albums →</button>
              </section>
            </div>
          </div>
        )}

        {view === "albums" && (
          <div className="workspace-stack">
            {selectedAlbum ? (
              <>
                <div className="detail-toolbar">
                  <button className="secondary-action" type="button" onClick={back}>← Albums</button>
                  <button className={starOverrides[selectedAlbum.id] ?? Boolean(selectedAlbum.starred) ? "secondary-action active-star" : "secondary-action"} type="button" onClick={() => void toggleStar(selectedAlbum)}>★ Favorite</button>
                </div>
                <section className="detail-hero">
                  <div className="detail-cover"><CoverArtwork coverId={selectedAlbum.coverArt}
                    seed={selectedAlbum.id} size={320} priority /></div>
                  <div><p className="eyebrow">{selectedAlbumInfo?.primaryKind ?? "Album"}</p>
                    <h2>{selectedAlbumInfo?.primary}</h2>
                    <div className="waxloom-detail-identity">
                      <p><span>Artist</span><strong>{selectedAlbumInfo?.artist}</strong></p>
                      <p><span>Album</span><strong>{selectedAlbumInfo?.album ?? "Not tagged"}</strong></p>
                      {selectedAlbumInfo?.track && <p><span>Track</span><strong>{selectedAlbumInfo.track}</strong></p>}
                    </div>
                    <p className="muted">{selectedAlbum.song?.length ?? selectedAlbum.songCount ?? 0} tracks · {formatDuration(selectedAlbum.duration)}
                      {selectedAlbum.year ? ` · ${selectedAlbum.year}` : ""}
                      {knownMusicValue(selectedAlbum.genre) ? ` · ${selectedAlbum.genre}` : ""}</p><div className="button-row"><button className="primary-action" type="button" disabled={albumDetailPending || !selectedAlbum.song?.length} onClick={() => player.playSongs(selectedAlbum.song ?? [], 0, { ordered: true })}>▶ Play album</button><button className="secondary-action" type="button" disabled={albumDetailPending || !selectedAlbum.song?.length} onClick={() => (selectedAlbum.song ?? []).forEach(player.addToQueue)}>+ Add to queue</button></div></div>
                </section>
                {albumDetailPending ? <div className="waxloom-detail-cover-pending" aria-label="Loading album tracks" role="status"><span /><span /><span /></div> : albumDetailError ? <div className="state-card state-card-error" role="alert">{albumDetailError}<button type="button" className="mini-action" onClick={() => openAlbum(selectedAlbum)}>Retry</button></div> : <SongTable songs={selectedAlbum.song ?? []} starOverrides={starOverrides} onToggleStar={(song) => void toggleStar(song)} onAddPlaylist={setPlaylistSongTarget} />}
              </>
            ) : (
              <>
                <div className="section-toolbar section-toolbar-summary">
                  <div><p className="eyebrow">Navidrome library</p><h2>Albums</h2></div>
                  <div className="filter-tabs">
                    {["newest", "recent", "frequent", "alphabeticalByName", "random", "starred"].map((mode) => (
                      <button className={albumMode === mode ? "filter-tab filter-tab-active" : "filter-tab"} type="button" key={mode} onClick={() => void loadAlbums(mode)}>{mode === "alphabeticalByName" ? "A–Z" : mode}</button>
                    ))}
                  </div>
                </div>
                {renderAlbumGrid(albums, true)}
              </>
            )}
          </div>
        )}

        {view === "artists" && (
          <div className="workspace-stack">
            {selectedArtist ? (
              <>
                <div className="detail-toolbar"><button className="secondary-action" type="button" onClick={back}>← Artists</button><button className={starOverrides[selectedArtist.id] ?? Boolean(selectedArtist.starred) ? "secondary-action active-star" : "secondary-action"} type="button" onClick={() => void toggleStar(selectedArtist)}>★ Favorite</button></div>
                <section className="detail-hero artist-detail-hero">
                  <div className="artist-avatar artist-avatar-large"><CoverArtwork coverId={selectedArtist.coverArt} seed={selectedArtist.id} size={320} priority /></div>
                  <div><p className="eyebrow">Artist</p><h2>{knownMusicValue(selectedArtist.name) ?? "Artist not tagged"}</h2><p className="muted">{selectedArtist.album?.length ?? selectedArtist.albumCount ?? 0} albums</p></div>
                </section>
                {renderAlbumGrid(selectedArtist.album ?? [])}
              </>
            ) : (
              <><div className="section-toolbar"><div><p className="eyebrow">Navidrome library</p><h2>Artists</h2><p className="muted">{artists.length} artists</p></div><button className="secondary-action" type="button" onClick={() => void loadArtists()}>Refresh</button></div>{artistsLoading && !artists.length ? <LibraryGridSkeleton label="Loading artists" /> : <VinylArtists artists={artists} onOpen={(artist) => void openArtist(artist)} />}</>
            )}
          </div>
        )}

        {view === "playlists" && (
          <div className="workspace-stack">
            {selectedPlaylist ? (
              <>
                <div className="detail-toolbar"><button className="secondary-action" type="button" onClick={back}>← Playlists</button><div className="button-row"><button className="secondary-action" type="button" onClick={() => void renamePlaylist()}>Rename</button><button className="secondary-action danger-action" type="button" onClick={() => void deleteCurrentPlaylist()}>Delete</button></div></div>
                <section className="panel playlist-header"><div><p className="eyebrow">Playlist</p><h2>{selectedPlaylist.name}</h2><p className="muted">{selectedPlaylist.entry?.length ?? selectedPlaylist.songCount ?? 0} tracks · {formatDuration(selectedPlaylist.duration)}</p></div><button className="primary-action" type="button" onClick={() => player.playSongs(selectedPlaylist.entry ?? [], 0, { ordered: true })}>▶ Play</button></section>
                <SongTable songs={selectedPlaylist.entry ?? []} starOverrides={starOverrides} onToggleStar={(song) => void toggleStar(song)} onAddPlaylist={setPlaylistSongTarget} onRemove={(index) => void removePlaylistSong(index)} />
              </>
            ) : (
              <><div className="section-toolbar"><div><p className="eyebrow">Navidrome</p><h2>Your playlists</h2><p className="muted">{playlists.length} playlists</p></div><div className="button-row"><button className="secondary-action" type="button" onClick={() => void loadPlaylists()}>Refresh</button><button className="primary-action" type="button" onClick={() => void createPlaylist()}>+ New playlist</button></div></div><VinylPlaylists playlists={playlists} onOpen={(playlist) => void openPlaylist(playlist)} /></>
            )}
          </div>
        )}

        {view === "favorites" && (
          <div className="workspace-stack">
            <div className="section-toolbar"><div><p className="eyebrow">Navidrome starred</p><h2>Favorites</h2></div><button className="secondary-action" type="button" onClick={() => void loadFavorites()}>Refresh</button></div>
            {favorites && (
              <section className="waxloom-favorites-grid">
                <div className="section-toolbar">
                  <p className="muted">{favorites.songs.length} favorite tracks</p>
                  <button className="secondary-action" type="button"
                    onClick={() => player.playSongs(favorites.songs, 0, { ordered: true })}
                    disabled={!favorites.songs.length}>▶ Play favorites</button>
                </div>
                <FavoriteTrackGrid songs={favorites.songs} starOverrides={starOverrides}
                  onToggleStar={(song) => void toggleStar(song)} onAddPlaylist={setPlaylistSongTarget} />
              </section>
            )}
          </div>
        )}

        {view === "search" && (
          <div className="workspace-stack">
            {!searchResults && <div className="state-card">Use the search box above to search your whole Navidrome library.</div>}
            {searchResults && <><section><h3>Artists <span className="muted-count">{searchResults.artists.length}</span></h3><VinylArtists artists={searchResults.artists} onOpen={(artist) => void openArtist(artist)} /></section><section><h3>Albums <span className="muted-count">{searchResults.albums.length}</span></h3>{renderAlbumGrid(searchResults.albums)}</section><section><div className="section-toolbar"><h3>Tracks <span className="muted-count">{searchResults.songs.length}</span></h3><button className="secondary-action" type="button" onClick={() => player.playSongs(searchResults.songs, 0, { ordered: true })} disabled={searchResults.songs.length === 0}>▶ Play results</button></div><SongTable songs={searchResults.songs} starOverrides={starOverrides} onToggleStar={(song) => void toggleStar(song)} onAddPlaylist={setPlaylistSongTarget} /></section></>}
          </div>
        )}

        {discoveryMounted && <div className="waxloom-preserved-view" hidden={view !== "discovery"}>
          <DiscoveryView active={view === "discovery"} onImportCandidate={handleDiscoveryImport} />
        </div>}

        {importsMounted && <div className="waxloom-preserved-view" hidden={view !== "imports"}>
          <ImportsView target={importTarget} playlists={playlists} onImported={handleImported}
            active={view === "imports"} navigationLocation={view === "imports" ? route.importLocation : null}
            onNavigateInternal={(location) => push({ view: "imports", importLocation: location })}
            onBackInternal={back} />
        </div>}
      </section>

      {!player.currentSong && !player.currentPreview && <aside className="console-idle-player" aria-label="Now playing"><div className="console-panel-label">NOW PLAYING <span>● IDLE</span></div><div className="console-idle-art" aria-hidden="true">◎</div><strong>No track selected</strong><p>Select a track or start Shuffle to begin listening.</p><button className="primary-action" type="button" disabled={shuffling} onClick={() => void shuffleSomething()}>Shuffle library</button><div className="console-idle-queue">UP NEXT <small>Nothing queued</small></div></aside>}
      <DownloadTray />

      {playlistSongTarget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setPlaylistSongTarget(null)}>
          <section className="modal" role="dialog" aria-modal="true" aria-label="Add to playlist" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-head"><div><p className="eyebrow">Add track</p><h3>{playlistSongTarget.title ?? "Unknown title"}</h3></div><button className="icon-button" type="button" onClick={() => setPlaylistSongTarget(null)}>×</button></div>
            <div className="modal-list">{playlists.map((playlist) => <button className="modal-list-item" type="button" key={playlist.id} onClick={() => void addTargetToPlaylist(playlist)}><strong>{playlist.name}</strong><span>{playlist.songCount ?? 0} tracks</span></button>)}</div>
            <button className="secondary-action" type="button" onClick={() => void createPlaylist()}>+ Create playlist</button>
          </section>
        </div>
      )}
    </main>
  );
}
