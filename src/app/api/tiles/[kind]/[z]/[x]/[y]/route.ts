// Same-origin tile proxy for 3D terrain (avoids browser CORS issues, adds caching).
// kind = "elevation" (AWS Terrain Tiles, Terrarium PNG) | "imagery" (Sentinel-2 cloudless 2016, CC BY 4.0)
// Only these two fixed upstreams and sane z/x/y values are allowed (not an open proxy).

export const runtime = "nodejs";

const UPSTREAM: Record<string, { url: (z: number, x: number, y: number) => string; type: string; maxZ: number }> = {
  elevation: {
    url: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
    type: "image/png",
    maxZ: 15,
  },
  imagery: {
    url: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`,
    type: "image/jpeg",
    maxZ: 14,
  },
};

export async function GET(_req: Request, { params }: { params: { kind: string; z: string; x: string; y: string } }) {
  const up = UPSTREAM[params.kind];
  const z = Number(params.z), x = Number(params.x), y = Number(params.y.replace(/\.(png|jpe?g)$/, ""));
  const n = 2 ** z;
  if (!up || ![z, x, y].every(Number.isInteger) || z < 0 || z > up.maxZ || x < 0 || y < 0 || x >= n || y >= n) {
    return new Response("Bad tile", { status: 400 });
  }
  try {
    const res = await fetch(up.url(z, x, y), { next: { revalidate: 60 * 60 * 24 * 30 }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return new Response(`Upstream ${res.status}`, { status: res.status === 404 ? 404 : 502 });
    return new Response(res.body, {
      headers: { "Content-Type": up.type, "Cache-Control": "public, max-age=2592000, immutable" },
    });
  } catch {
    return new Response("Upstream unavailable", { status: 502 });
  }
}
