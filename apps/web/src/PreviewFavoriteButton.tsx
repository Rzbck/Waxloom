import { useEffect, useState } from "react";
import { api } from "./api";
import { authorizeYouTubeImport, enqueueDiscoveryDownload, enqueueSelectedYouTube, useDownloads } from "./downloadQueue";
import type { DiscoveryCandidate, Song, YouTubeBrowseTrack } from "./types";

type Identity = { recording_mbid: string; artist: string; title: string };
const normalized = (s?: string) => (s ?? "").normalize("NFKC").trim().toLocaleLowerCase();
function matches(song: Song, track: Identity) {
  return normalized(song.artist) === normalized(track.artist) && normalized(song.title) === normalized(track.title);
}
export function PreviewFavoriteButton({ track, songId, candidate, youtube, onManual, className = "", showLabel = false }: {
  track: Identity; songId?: string; candidate?: DiscoveryCandidate; youtube?: YouTubeBrowseTrack;
  onManual?: (candidate: DiscoveryCandidate) => void; className?: string; showLabel?: boolean;
}) {
  const [stars, setStars] = useState<Song[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const downloads = useDownloads();
  const job = downloads.find((item) => item.id === track.recording_mbid);
  const favorite = stars.some((song) => songId ? song.id === songId : matches(song, track));
  useEffect(() => {
    let live = true, epoch = 0;
    const refresh = () => {
      const generation = ++epoch;
      void api.starred().then(result => { if (live && generation === epoch) setStars(result.songs ?? []); }).catch(() => {});
    };
    refresh();
    window.addEventListener("waxloom-starred-changed", refresh);
    return () => { live = false; window.removeEventListener("waxloom-starred-changed", refresh); };
  }, []);
  async function toggle() {
    if (busy || job?.favoritePending) return;
    setBusy(true); setError("");
    try {
      if (songId) {
        const current = (await api.starred()).songs.some(song => song.id === songId);
        await api.setStarred(songId, !current);
        return;
      }
      // Never star a fuzzy match. Ambiguous duplicates require a library selection.
      const result = await api.search(track.title, 50);
      const exact = (result.songs ?? []).filter(song => matches(song, track));
      const chosen = exact.find(song => song.id === job?.songId) ?? (exact.length === 1 ? exact[0] : undefined);
      if (chosen) {
        const current = (await api.starred()).songs.some(song => song.id === chosen.id);
        await api.setStarred(chosen.id, !current);
      } else if (exact.length > 1) {
        throw new Error("Several library versions match. Select the exact version in the library.");
      } else {
        if (!window.confirm("This track is not in your library yet. Import it and add it to Favorites?")) return;
        const videoId = track.recording_mbid.startsWith("yt:") ? track.recording_mbid.slice(3) : "";
        const source = youtube ?? (/^[A-Za-z0-9_-]{11}$/.test(videoId) ? {
          kind: "track" as const, id: videoId, title: track.title, suggested_artist: track.artist,
          suggested_title: track.title, url: "https://www.youtube.com/watch?v=" + videoId,
        } : undefined);
        if (source) {
          if (!authorizeYouTubeImport()) return;
          if (!enqueueSelectedYouTube(source, true, undefined, { artist: track.artist, title: track.title }, true))
            throw new Error("Could not queue this track. Retry from Imports.");
        } else if (candidate) {
          enqueueDiscoveryDownload(candidate, onManual ?? (() => {}), undefined, true);
        } else throw new Error("Choose the source in Imports first.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update Favorites");
    } finally { setBusy(false); }
  }
  const label = favorite ? "Remove from Favorites" : "Add to Favorites";
  return <button type="button" className={"waxloom-explicit-favorite " + className + (favorite ? " is-active" : "")}
    aria-label={label + ": " + track.title} title={error || (job?.favoritePending ? "Adding to Favorites after indexing" : label)}
    aria-pressed={favorite} disabled={busy || job?.favoritePending} onClick={() => void toggle()}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill={favorite ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 10v12M15 6l-1 4h4.8a2 2 0 0 1 1.9 2.6l-2.9 8A2 2 0 0 1 15.9 22H4V10h5l4.5-7a2 2 0 0 1 2.3 0 2 2 0 0 1 1 2.4L15 6Z"/>
    </svg>{showLabel && <span>{busy || job?.favoritePending ? "Saving..." : favorite ? "Favorited" : "Favorite"}</span>}
    {error && <span className="waxloom-favorite-error" role="alert">{error}</span>}
  </button>;
}
