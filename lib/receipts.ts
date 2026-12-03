// Receipts on disk. One JSON file per receipt, plus a small index from request id to receipt id
// so a repeated request returns the stored answer. A hosted deploy needs a key-value store instead.

import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import type { TrustAnswer } from "./types";

const DIR = path.join(process.cwd(), "data", "receipts");
const BY_REQUEST = path.join(DIR, "by-request");

function safeId(id: string): string | null {
  return /^[A-Za-z0-9_-]{4,80}$/.test(id) ? id : null;
}

function requestFile(requestId: string): string {
  const h = createHash("sha256").update(requestId).digest("hex").slice(0, 32);
  return path.join(BY_REQUEST, `${h}.json`);
}

async function ensureDirs(): Promise<void> {
  await fs.mkdir(BY_REQUEST, { recursive: true });
}

export async function saveReceipt(a: TrustAnswer): Promise<void> {
  const id = safeId(a.receipt_id);
  if (!id) throw new Error("bad receipt id");
  await ensureDirs();
  await fs.writeFile(path.join(DIR, `${id}.json`), JSON.stringify(a, null, 1), "utf8");
  await fs.writeFile(requestFile(a.request_id), JSON.stringify({ receipt_id: id }), "utf8");
}

export async function loadReceipt(receiptId: string): Promise<TrustAnswer | null> {
  const id = safeId(receiptId);
  if (!id) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(DIR, `${id}.json`), "utf8")) as TrustAnswer;
  } catch {
    return null;
  }
}

/** The receipt id reserved for a request id, if this request was seen before. */
export async function receiptIdForRequest(requestId: string): Promise<string | null> {
  try {
    const j = JSON.parse(await fs.readFile(requestFile(requestId), "utf8")) as { receipt_id: string };
    return j.receipt_id;
  } catch {
    return null;
  }
}

/** Reserve a receipt id for a request before the debit, so a repeat uses the same Creem reference. */
export async function reserveReceiptId(requestId: string, receiptId: string): Promise<void> {
  await ensureDirs();
  await fs.writeFile(requestFile(requestId), JSON.stringify({ receipt_id: receiptId }), "utf8");
}

export async function listReceipts(limit = 20): Promise<TrustAnswer[]> {
  try {
    const names = (await fs.readdir(DIR)).filter((n) => n.startsWith("rcp_") && n.endsWith(".json"));
    names.sort().reverse(); // ulid ids sort by time
    const out: TrustAnswer[] = [];
    for (const n of names.slice(0, limit)) {
      try {
        out.push(JSON.parse(await fs.readFile(path.join(DIR, n), "utf8")) as TrustAnswer);
      } catch {
        // an unreadable file is skipped; it is not replaced with invented content
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Forget a reservation when nothing was charged (for example a 402), so the same request id can be sent again. */
export async function releaseReceiptId(requestId: string): Promise<void> {
  try {
    await fs.unlink(requestFile(requestId));
  } catch {
    // nothing reserved
  }
}
