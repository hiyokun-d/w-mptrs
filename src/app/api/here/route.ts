import type { NextRequest } from "next/server";
import { getHere } from "@/lib/weather/bmkg-extra";

// GET ?lat&lng → conditions where you are: BMKG kecamatan forecast (now and
// the next day), Open-Meteo current rain, any BMKG warning covering the
// point, and a quake felt in Jabodetabek. Rounded to ~1 km so nearby
// requests share the cache.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const lat = Number(q.get("lat"));
  const lng = Number(q.get("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !q.get("lat"))
    return Response.json({ error: "lat and lng required" }, { status: 400 });
  const here = await getHere(+lat.toFixed(2), +lng.toFixed(2));
  return Response.json(here, {
    headers: { "Cache-Control": "public, max-age=120, s-maxage=300" },
  });
}
