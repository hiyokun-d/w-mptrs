import { getIndoor } from "@/lib/server/network";

// GET /api/indoor → station and halte interiors (real OSM shells; the
// interior is generated on the device). JSON, not the .gz file, so older
// Safari without DecompressionStream can read it.
export async function GET() {
  const f = await getIndoor();
  if (!f) return Response.json({ error: "no indoor file" }, { status: 404 });
  return Response.json(f, {
    headers: {
      "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
