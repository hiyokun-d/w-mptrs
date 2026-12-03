import type { IndoorFile } from "@/lib/core/indoor";
import "server-only";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { StopsInfo, type StopsInfoFile } from "@/lib/core/facilities";
import { Network, type NetworkFile } from "@/lib/core/network";

// The network built by scripts/build-network.ts, loaded once per server
// instance (~100 ms) and again if the file is rebuilt. The same file is
// served to browsers for offline use.

const FILE = path.join(process.cwd(), "public/network/network.json.gz");
let net: { mtime: number; p: Promise<Network> } | null = null;

export async function getNetwork(): Promise<Network> {
  const mtime = (await stat(FILE)).mtimeMs;
  if (net?.mtime !== mtime) {
    const p = readFile(FILE).then(
      (buf) =>
        new Network(
          JSON.parse(gunzipSync(buf).toString("utf8")) as NetworkFile,
        ),
    );
    net = { mtime, p };
    p.catch(() => {
      if (net?.p === p) net = null;
    });
  }
  return net.p;
}

// Halte and station facilities (scripts/stop-facilities.ts). Optional: the
// planner works without them, it just can't price access time.
const INFO = path.join(process.cwd(), "public/network/stops-info.json.gz");
let info: { mtime: number; p: Promise<StopsInfo | null> } | null = null;

export async function getStopsInfo(): Promise<StopsInfo | null> {
  const mtime = await stat(INFO)
    .then((s) => s.mtimeMs)
    .catch(() => -1);
  if (mtime < 0) return null;
  if (info?.mtime !== mtime) {
    const p = readFile(INFO)
      .then(
        (buf) =>
          new StopsInfo(
            JSON.parse(gunzipSync(buf).toString("utf8")) as StopsInfoFile,
          ),
      )
      .catch(() => null);
    info = { mtime, p };
  }
  return info.p;
}

// ── station / halte interiors (scripts/stop-indoor.ts) ─────────────────────

const INDOOR = path.join(process.cwd(), "public/network/indoor.json.gz");
let indoor: { mtime: number; p: Promise<IndoorFile | null> } | null = null;

export async function getIndoor(): Promise<IndoorFile | null> {
  const mtime = await stat(INDOOR)
    .then((s) => s.mtimeMs)
    .catch(() => -1);
  if (mtime < 0) return null;
  if (indoor?.mtime !== mtime) {
    const p = readFile(INDOOR)
      .then((buf) => JSON.parse(gunzipSync(buf).toString("utf8")) as IndoorFile)
      .catch(() => null);
    indoor = { mtime, p };
  }
  return indoor.p;
}
