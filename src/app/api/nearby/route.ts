import type { NextRequest } from "next/server";
import { nearby } from "@/lib/core/nearby";
import { getNetwork, getStopsInfo } from "@/lib/server/network";

// GET /api/nearby?lat&lng[&r=600][&t=ms] → lines within a short walk,
// grouped (BRT, JakLingko feeders, rail), nearest stop, walk, headway now.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const lat = Number(q.get("lat"));
  const lng = Number(q.get("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng))
    return Response.json({ error: "lat and lng required" }, { status: 400 });
  const r = Math.min(1500, Math.max(150, Number(q.get("r")) || 600));
  const t = Number(q.get("t")) || Date.now();
  const [net, info] = await Promise.all([getNetwork(), getStopsInfo()]);
  return Response.json(nearby(net, lat, lng, t, r, info), {
    headers: { "cache-control": "public, max-age=60" },
  });
}
