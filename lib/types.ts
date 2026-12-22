import type { ExpandMode } from "@/lib/expandMode";

// In-memory only — never persisted to IndexedDB. Represents audio that is
// either freshly captured (recording/upload) or re-attached by the user from
// their device for the current viewing session.
export type SessionAudio = {
  kind: "upload" | "recording";
  name: string;
  sizeLabel: string;
  mimeType: string;
  durationMs: number;
  blob: Blob;
};

export type Bookmark = {
  id: string;
  label: string;
  atMs: number;
};

// In-memory only — never persisted to IndexedDB. A lecture reference document
// (slides/notes) attached just before running analysis. Only its filename is
// kept afterward, same as SessionAudio's relationship to audioFileName.
export type ReferenceDocument = {
  name: string;
  sizeLabel: string;
  mimeType: string;
  blob: Blob;
};

// A reference document kept for good in Vercel Blob (private) so every later
// "자료 추가해서 다시 분석" uses it again without the user re-uploading it —
// the server re-reads it from `url` and hands it to the AI each time (Gemini's
// own file copies expire after 48 hours, the blob doesn't). Deleted when the
// user removes it from a re-analysis or the session is permanently deleted.
export type StoredReferenceFile = {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  url: string;
  uploadedAt: number;
  // The global slide numbers (slideImages' `page`) this PDF's pages were
  // given, when known — so removing the file also stops sending its slides.
  slidePages?: { start: number; end: number };
};

// A single PDF reference-doc page, rendered client-side to an image.
// Persisted separately from LectureSession (its own IndexedDB store, keyed
// by sessionId) since it's meaningfully larger than the rest of a session's
// data — see lib/db.ts's slideImages store.
export type SlideImage = {
  page: number;
  dataUrl: string;
};

export type TranscriptSegment = {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  // "blocked" marks a placeholder for a stretch of a split recording that
  // Gemini refused to transcribe (PROHIBITED_CONTENT) — see
  // app/api/transcribe-and-summarize's chunked path.
  source?: "blocked";
};

// A stretch of a split recording that Gemini refused (PROHIBITED_CONTENT)
// and the analysis skipped instead of aborting. Shown above the lecture note
// and when the job finishes (lib/geminiMessages.ts describeBlockedChunks).
export type BlockedChunkNotice = {
  // 1-based position among the recording's chunks.
  chunkIndex: number;
  chunkCount: number;
  startMs: number;
  endMs: number | null;
};

export type ChecklistItem = {
  id: string;
  text: string;
  done: boolean;
};

export type AiResult = {
  transcript: TranscriptSegment[];
  fullText: string;
  summary: string;
  lectureNote: string;
  checklist: ChecklistItem[];
  blockedChunks?: BlockedChunkNotice[];
  // Absent = Gemini.
  engine?: AnalysisEngine;
  // Set when the user, after a failed Gemini analysis, explicitly approved
  // re-running it on OpenAI (RecordingDetailView's retry button):
  // "policy" = Gemini refused it (PROHIBITED_CONTENT), "error" = it failed
  // for another reason.
  userApprovedFallback?: UserApprovedFallbackReason;
};

// Which pipeline analyzes a recording. "gemini" = app/api/transcribe-and-summarize
// (always used by the main analyze button), "openai" =
// app/api/transcribe-openai (Whisper + GPT, never touches Gemini) — only
// ever started by the user from the retry button shown after a Gemini failure.
export type AnalysisEngine = "gemini" | "openai";

export type UserApprovedFallbackReason = "policy" | "error";

// Persisted shape — pure text/number metadata only. The audio itself lives on
// the user's device (downloaded on recording, or already local for uploads);
// audioFileName is the filename to look for when re-attaching it.
// The note as it was right before a re-analysis or an "AI 심화 탐구" save
// replaced it — one slot per lecture ("↩ 직전 노트로 되돌리기"). Reverting
// swaps it with the current note, so pressing again comes back. The
// transcript and reference files are never part of it.
export type NoteSnapshot = {
  summary: string;
  lectureNote: string;
  checklist: ChecklistItem[];
  // When it stopped being the current note.
  savedAt: number;
  // What replaced it: a re-analysis, a deep-dive save, or a revert (swap).
  reason: "reanalysis" | "deepDive" | "revert";
};

export type LectureSession = {
  id: string;
  title: string;
  category: string;
  createdAt: number;
  updatedAt: number;
  durationMs: number;
  audioFileName: string;
  audioMimeType: string;
  bookmarks: Bookmark[];
  keywords: string[];
  referenceFileNames: string[];
  // Absent on sessions analyzed before reference files were kept — those
  // only have referenceFileNames.
  referenceFiles?: StoredReferenceFile[];
  aiResult: AiResult | null;
  previousNote?: NoteSnapshot;
  // Soft-delete marker (epoch ms) — null/undefined means active. A session
  // moved to trash stays a full row in IndexedDB/Redis (see lib/db.ts,
  // app/api/sync/route.ts) rather than being removed outright, specifically
  // so the cross-device merge in lib/sync.ts has something to actually
  // merge: a plain removal is invisible to a union-by-id merge (the other
  // side just re-adds it), while a `deletedAt` bump is a normal field
  // change that the existing "newest updatedAt wins" logic already handles
  // correctly.
  deletedAt: number | null;
  // Manual drag-to-reorder position within a category (see
  // components/CategoryListView.tsx) — higher sorts first, same direction
  // as updatedAt so a never-reordered list looks identical to before this
  // field existed (see lib/db.ts's listSessions). A single global number
  // rather than per-category: filtering to one category and sorting by it
  // already produces a correct per-category order on its own, without
  // needing to track a separate position per category a session could move
  // through.
  sortOrder: number;
};

export type LectureSessionSummary = {
  id: string;
  title: string;
  category: string;
  updatedAt: number;
  durationMs: number;
  hasAiResult: boolean;
  deletedAt: number | null;
  sortOrder: number;
};

export type ChecklistFeedItem = ChecklistItem & {
  sessionId: string;
  sessionTitle: string;
  category: string;
};

// In-memory only — a pending AI deep-dive suggestion awaiting review in the
// DeepDiveModal. Only merged into the persisted lectureNote text once confirmed.
export type DraftBlock = {
  id: string;
  sourceQuestion: string;
  anchorText: string;
  title: string;
  // Markdown body — free-form (headings/bullets/tables/images), not locked to
  // a fixed 개념/설명/예시 structure. See app/api/expand-note/route.ts.
  content: string;
  status: "pending" | "confirmed";
  // Absent on blocks from before the mode split (treated as a plain deep dive).
  mode?: ExpandMode;
};
