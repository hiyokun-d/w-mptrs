import { getClouds } from "@/lib/weather/clouds";

// GET → low / mid / high cloud cover, CAPE and cloud base over Jabodetabek
export async function GET() {
  try {
    return Response.json(await getClouds(), {
      headers: { "Cache-Control": "public, max-age=900, s-maxage=1800" },
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 503 });
  }
}
