// The attendance worker uses a mean spherical Earth and rounds before comparing.
const R = 6371008.8;
const rad = Math.PI / 180;
export function valid(p) {
  return Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p?.lng) && Math.abs(p.lng) <= 180;
}
export function metres(left, right) {
  if (!valid(left) || !valid(right)) throw new RangeError("Invalid position");
  const toRad = degrees => degrees * Math.PI / 180;
  const a = Math.sin(toRad(right.lat - left.lat) / 2) ** 2 +
    Math.cos(toRad(left.lat)) * Math.cos(toRad(right.lat)) *
    Math.sin(toRad(right.lng - left.lng) / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))));
}
export function move(p, bearing, distance) {
  const d = distance / R, b = bearing * rad, a = p.lat * rad;
  const lat = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b));
  const lng = p.lng + Math.atan2(Math.sin(b)*Math.sin(d)*Math.cos(a),
    Math.cos(d)-Math.sin(a)*Math.sin(lat)) / rad;
  return {lat: lat/rad, lng: (lng + 540) % 360 - 180};
}
export function same(a,b) {
  return !!a && !!b && a.lat === b.lat && a.lng === b.lng && a.radiusMeters === b.radiusMeters;
}
export function outline(zone, n=180) {
  const points = Array.from({length:n}, (_,i) => move(zone, -360*i/n, zone.radiusMeters));
  return [...points,points[0]];
}
// A branch only. No punch point, device position, employee ID or GPS accuracy leaves this view.
export function kml(zone, label) {
  if (!valid(zone) || !(zone.radiusMeters > 0)) throw new RangeError("Invalid zone");
  const point = p => p.lng.toFixed(9)+","+p.lat.toFixed(9)+",0";
  const title = String(label).replace(/[&<>"']/g, ch => "&#"+ch.charCodeAt(0)+";");
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<name>${title}</name>
<LookAt><longitude>${zone.lng}</longitude><latitude>${zone.lat}</latitude><range>${Math.max(130,zone.radiusMeters*5)}</range><tilt>0</tilt><heading>0</heading></LookAt>
<Style id="fence"><LineStyle><color>ff51720a</color><width>3</width></LineStyle><PolyStyle><color>3758a21b</color></PolyStyle></Style>
<Placemark><name>${title} · ${zone.radiusMeters} m</name><styleUrl>#fence</styleUrl>
<Polygon><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><outerBoundaryIs><LinearRing><coordinates>
${outline(zone).map(point).join("\n")}
</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>${title}</name><Point><coordinates>${point(zone)}</coordinates></Point></Placemark>
</Document></kml>`;
}
