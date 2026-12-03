import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

// The database only keeps research data and caches: routing, weather, the
// halte guide and "around you" never need it. So it must never take the app
// down with it (a paused Supabase project, no DATABASE_URL on a fresh
// deploy, a network blip):
//   - connections give up after 3 s instead of hanging a request
//   - after a failure, `tryDb` skips the database for 30 s (circuit
//     breaker) so every request doesn't wait for the same timeout
//   - callers get null and fall back (no cache, 503 so the app's offline
//     queue keeps the rows and sends them later)

/** a DATABASE_URL is set at all */
export const dbConfigured = !!process.env.DATABASE_URL;

function createPrismaClient() {
  const adapter = new PrismaPg({
    // without a URL the client still constructs; tryDb never calls it
    connectionString:
      process.env.DATABASE_URL ?? "postgresql://offline@127.0.0.1:1/offline",
    connectionTimeoutMillis: 3000,
    query_timeout: 8000,
    idleTimeoutMillis: 30_000,
    max: 5,
  });
  return new PrismaClient({ adapter });
}

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const db = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;

let downUntil = 0;
let lastError = "";

/** the database is known to be unavailable right now */
export function dbDown(): boolean {
  return !dbConfigured || Date.now() < downUntil;
}

export function dbState(): {
  configured: boolean;
  down: boolean;
  error: string;
} {
  return { configured: dbConfigured, down: dbDown(), error: lastError };
}

/**
 * Run a database call, or return null when the database is missing, known
 * to be down, or fails now (then it is skipped for the next 30 s).
 */
export async function tryDb<T>(
  fn: (d: PrismaClient) => Promise<T>,
): Promise<T | null> {
  if (dbDown()) return null;
  try {
    return await fn(db);
  } catch (e) {
    lastError = e instanceof Error ? e.message.slice(0, 200) : String(e);
    downUntil = Date.now() + 30_000;
    console.warn("[db] unavailable, running without it for 30 s:", lastError);
    return null;
  }
}
