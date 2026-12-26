type Point = {lat: number; lng: number; accuracy?: number};
export type Geometry = {lat: number; lng: number; radiusMeters: number};
export function mountZone(root: HTMLElement, options: {
  name: string;
  saved?: Geometry;
  initial: Geometry;
  canEdit: boolean;
  language: "ar" | "en";
  googleKey?: string;
  leaflet: () => Promise<unknown>;
  tiles?: { url: string; attribution: string };
  locate: () => Promise<Point>;
  onChange: (next: Geometry) => void;
}): () => void;
