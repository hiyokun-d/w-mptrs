import type { NextRequest } from "next/server";
import { road } from "@/lib/server/osrm";

// GET ?from=lat,lng&to=lat,lng&profile=car|foot → road geometry, so the app
// can redraw any leg the planner could only draw as a straight line
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const pt = (s: string | null) => {
    const [lat, lng] = (s ?? "").split(",").map(Number);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  };
  const a = pt(q.get("from"));
  const b = pt(q.get("to"));
  if (!a || !b)
    return Response.json({ error: "from and to required" }, { status: 400 });
  const foot = q.get("profile") === "foot";
  // no footpath answer: the road network is still a walkable line
  const r =
    (foot ? await road("foot", a, b) : null) ?? (await road("car", a, b));
  if (!r) return Response.json({ error: "no road" }, { status: 503 });
  return Response.json(r, {
    headers: { "Cache-Control": "public, max-age=86400" },
  });
}
