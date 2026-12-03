import { getStopsInfo } from "@/lib/server/network";

// GET /api/stops → halte and station facilities (OSM), ~20 KB compressed.
// Served as JSON (not the .gz file) so browsers without DecompressionStream
// (older Safari) can read it too.
export async function GET() {
  const info = await getStopsInfo();
  if (!info)
    return Response.json({ error: "no facilities file" }, { status: 404 });
  return Response.json(info.file, {
    headers: {
      "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
