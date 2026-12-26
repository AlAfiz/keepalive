import type { EvidenceBundle, ScanReport } from "./types.js";

/**
 * Strips credentials, query parameters, and potential API keys from an RPC URL
 * before writing it into shareable audit reports or evidence bundles.
 */
export function sanitizeRpcUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    // Redact path segments that look like inline `/api=<key>` tokens (e.g. Liquify style).
    parsed.pathname = parsed.pathname.replace(/\/api=[^/]+/gi, "/api=[REDACTED]");
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return "[INVALID_RPC_URL]";
  }
}

/** Computes a SHA-256 hex digest using standard Web Crypto (works in Node 22+ and browsers). */
export async function sha256Hex(payload: string): Promise<string> {
  const data = new TextEncoder().encode(payload);
  const hashBuffer = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Wraps a `ScanReport` in a reproducible `EvidenceBundle` with its SHA-256 digest. */
export async function createEvidenceBundle(report: ScanReport): Promise<EvidenceBundle> {
  const canonical = JSON.stringify(report, null, 2);
  const sha256 = await sha256Hex(canonical);
  return { report, sha256 };
}

/** Writes an `EvidenceBundle` JSON file to disk (Node.js runtime only). */
export async function exportEvidenceBundle(
  report: ScanReport,
  outPath: string,
): Promise<EvidenceBundle> {
  const bundle = await createEvidenceBundle(report);
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  return bundle;
}
