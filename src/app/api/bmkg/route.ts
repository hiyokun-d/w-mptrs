import { getQuake } from "@/lib/weather/bmkg-extra";
import { getWarnings } from "@/lib/weather/bmkg-warnings";

// GET → BMKG early warnings over Jabodetabek (polygons, valid time) and the
// latest quake felt here, for the map and the alert banner.
export async function GET() {
  const [warnings, quake] = await Promise.all([
    getWarnings().catch(() => []),
    getQuake(),
  ]);
  return Response.json(
    { warnings, quake, at: Date.now() },
    { headers: { "Cache-Control": "public, max-age=120, s-maxage=300" } },
  );
}
