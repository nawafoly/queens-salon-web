import { useEffect, useRef } from "react";
import { getBrowserPosition, type WorkZone } from "../../../services/attendanceSettingsService";
import { mountZone, type Geometry } from "./viewer.mjs";
import { loadLeaflet } from "./loadLeaflet.mjs";

type MapProps = {
  language: "ar" | "en";
  initial: WorkZone;
  saved?: WorkZone;
  canEdit: boolean;
  busy: boolean;
  onChange: (next: Geometry) => void;
};

const googleKey = String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "").trim();
const url = String(import.meta.env.VITE_ZONE_TILE_URL || "").trim();
const credit = String(import.meta.env.VITE_ZONE_TILE_CREDIT || "").trim();
const tiles = url.startsWith("https://") && credit
  ? {url, attribution: credit.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")}
  : undefined;

export default function ZoneMap({ language, initial, saved, canEdit, busy, onChange }: MapProps) {
  const host = useRef<HTMLDivElement>(null);
  // Keyed by selection/reload, not by geometry. Preserve pan, zoom and undo during a drag.
  const latest = useRef({initial, saved, onChange});
  useEffect(() => { latest.current = {initial, saved, onChange}; }, [initial, saved, onChange]);
  useEffect(() => {
    if (!host.current) return;
    const snapshot = latest.current;
    return mountZone(host.current, {
      initial: snapshot.initial, saved: snapshot.saved, name: snapshot.initial.name,
      language, canEdit, googleKey, tiles, leaflet: loadLeaflet,
      onChange: next => latest.current.onChange(next),
      locate: () => getBrowserPosition({
        maximumAge: 0, enableHighAccuracy: true, useFreshLocationCache: false,
        timeout: 18000, targetAccuracyMeters: 15,
      }),
    });
  }, [language, canEdit]);
  return <div className="mz" ref={host} inert={busy} />;
}
