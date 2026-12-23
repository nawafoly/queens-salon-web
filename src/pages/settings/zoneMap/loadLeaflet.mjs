export async function loadLeaflet() {
  const [mod] = await Promise.all([import("leaflet"), import("leaflet/dist/leaflet.css")]);
  return mod.default || mod;
}
