// Server side of sending slide thumbnails through Vercel Blob instead of the
// request body. Every PDF page goes to the AI as a small image (the note's
// ![슬라이드 N](slide_N) placeholders), and inlined as base64 in the JSON
// body a long slide deck alone blew past Vercel's 4.5MB request-body cap
// (HTTP 413) — compressing the PDF didn't help, the page count is what
// matters. The browser now uploads them as one JSON file
// (uploadSlideThumbnails in lib/blobUpload.ts) and sends only its reference.

import { del, get } from "@vercel/blob";
import { parseBlobRef } from "@/lib/analysisPipeline";
import type { IncomingSlideThumbnail } from "@/lib/geminiAnalysis";

function isOwnPrivateBlobUrl(rawUrl: string): boolean {
  try {
    const { protocol, hostname } = new URL(rawUrl);
    return protocol === "https:" && hostname.endsWith(".private.blob.vercel-storage.com");
  } catch {
    return false;
  }
}

function isSlideThumbnail(item: unknown): item is IncomingSlideThumbnail {
  const slide = item as Partial<IncomingSlideThumbnail> | null;
  return !!slide && typeof slide.page === "number" && typeof slide.dataUrl === "string";
}

// The thumbnails a request carries: from `slideThumbnailsBlob` (the JSON file
// in Blob, deleted once read — it only ferries this one request) or, from a
// page loaded before this change, inline `slideThumbnails`. Sorted by page.
export async function readSlideThumbnails(body: {
  slideThumbnails?: unknown;
  slideThumbnailsBlob?: unknown;
}): Promise<IncomingSlideThumbnail[]> {
  let raw: unknown[] = Array.isArray(body.slideThumbnails) ? body.slideThumbnails : [];
  const ref = body.slideThumbnailsBlob ? parseBlobRef(body.slideThumbnailsBlob) : null;
  if (ref && isOwnPrivateBlobUrl(ref.url)) {
    try {
      const result = await get(ref.url, { access: "private" });
      if (!result) throw new Error("슬라이드 이미지 파일을 찾을 수 없습니다. 다시 시도해주세요.");
      const parsed = JSON.parse(await new Response(result.stream).text()) as unknown;
      if (Array.isArray(parsed)) raw = parsed;
    } finally {
      await del(ref.url).catch(() => {});
    }
  }
  return raw.filter(isSlideThumbnail).sort((a, b) => a.page - b.page);
}
