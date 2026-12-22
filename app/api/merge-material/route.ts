import { NextResponse, after } from "next/server";
import { runWithJobDeadline } from "@/lib/jobDeadline";
import { GoogleGenAI } from "@google/genai";
import type { File as GenAiFile } from "@google/genai";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  buildAnalysisResult,
  formatBookmarkLines,
  parseBlobRef,
  reportStage,
  transcriptToCheckpointSegments,
  writeJobRecord,
  segmentsToTranscriptText,
} from "@/lib/analysisPipeline";
import type { BlobRef, IncomingBookmark } from "@/lib/analysisPipeline";
import {
  callAnalysisWorker,
  deleteUploadedFile,
  describeGeminiError,
  uploadReferenceFiles,
} from "@/lib/geminiAnalysis";
import type { IncomingSlideThumbnail } from "@/lib/geminiAnalysis";
import { getRedisClient, isRedisConfigured } from "@/lib/redis";
import { readSlideThumbnails } from "@/lib/slideThumbnailsBlob";
import { getSessions } from "@/lib/syncStore";
import type { BlockedChunkNotice, TranscriptSegment } from "@/lib/types";

// "자료 추가해서 다시 분석": rebuilds an analyzed session's lecture note from
// its EXISTING transcript plus its reference material — the files the session
// already keeps (StoredReferenceFile, lib/types.ts) together with any newly
// added ones; the client sends the whole set in referenceBlobs. No audio is
// read and no speech-to-text runs — only the analysis step, with the same
// prompt as a normal analysis (lib/analysisPrompt.ts), so the attached
// material becomes the note's backbone and the professor's words still
// override it (the Core Backbone / Verbal Override rules).
//
// Same job shape as app/api/transcribe-and-summarize: POST starts the work in
// after() and returns a jobId; the client polls transcribe-and-summarize's
// GET ?jobId= (shared `job:{id}` record). The result carries the new
// summary/lectureNote/checklist; the client keeps its own transcript.
//
// scriptOnly: "자료 없이 스크립트만 재분석" — no files at all, just the saved
// transcript through the text analysis step again (e.g. after a cut-off note
// or a prompt update). With zero reference files buildAnalysisPrompt drops the
// 교재 중심(Core Backbone) rules and writes a plain 단권화 note; no audio model
// and no speech-to-text are involved either way. The cut-off note repair
// (lib/noteCompletion.ts) runs inside callAnalysisWorker, so it covers both.

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

// Kept + newly added files together (MAX_MERGE_FILES in RecordingDetailView).
const MAX_REFERENCE_FILES = 8;
const MAX_SLIDE_THUMBNAILS = 120;

type MergeRequestBody = {
  sessionId?: unknown;
  referenceBlobs?: unknown;
  // Slide images: a JSON file in Blob (lib/slideThumbnailsBlob.ts); inline
  // slideThumbnails only from a page loaded before that change.
  slideThumbnailsBlob?: unknown;
  slideThumbnails?: unknown;
  keywords?: unknown;
  bookmarks?: unknown;
  // The browser's own copy — used only when the transcript can't be read
  // from the cloud (signed out, or the session was never synced).
  transcript?: unknown;
  // true = re-analyze the transcript alone; referenceBlobs must be empty.
  scriptOnly?: unknown;
};

const MERGE_STAGE = "기존 녹음 스크립트와 새 자료를 병합하여 단권화 중입니다...";
const SCRIPT_ONLY_STAGE = "기존 녹음 스크립트만으로 강의노트를 다시 만드는 중입니다...";

function isTranscriptSegment(value: unknown): value is TranscriptSegment {
  const s = value as Partial<TranscriptSegment> | null;
  return !!s && typeof s.text === "string" && typeof s.startMs === "number" && typeof s.endMs === "number";
}

// The transcript as saved in the cloud copy of this session (lib/syncStore.ts),
// for a signed-in user — the client pushes its latest copy right before
// calling this route, so it's current.
async function loadCloudTranscript(
  sessionId: string,
): Promise<{ transcript: TranscriptSegment[]; blockedChunks?: BlockedChunkNotice[] } | null> {
  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  const redis = getRedisClient();
  if (!email || !redis) return null;
  const [stored] = await getSessions(redis, email, [sessionId]);
  const transcript = stored?.aiResult?.transcript;
  if (!Array.isArray(transcript) || transcript.length === 0) return null;
  return { transcript, blockedChunks: stored?.aiResult?.blockedChunks };
}

async function runMergeJob(
  apiKey: string,
  jobId: string,
  transcript: TranscriptSegment[],
  blockedChunks: BlockedChunkNotice[] | undefined,
  referenceBlobs: BlobRef[],
  slideThumbnails: IncomingSlideThumbnail[],
  keywords: string[],
  bookmarks: IncomingBookmark[],
) {
  const ai = new GoogleGenAI({ apiKey });
  let uploadedReferences: GenAiFile[] = [];
  try {
    if (referenceBlobs.length > 0) {
      await reportStage(jobId, `참고 자료 ${referenceBlobs.length}개를 AI에 올리는 중...`);
      uploadedReferences = await uploadReferenceFiles(ai, apiKey, referenceBlobs);
    }

    await reportStage(jobId, referenceBlobs.length > 0 ? MERGE_STAGE : SCRIPT_ONLY_STAGE);
    const segments = transcriptToCheckpointSegments(transcript);
    const analysis = await callAnalysisWorker(
      ai,
      { kind: "transcript", text: segmentsToTranscriptText(segments) },
      uploadedReferences,
      slideThumbnails,
      keywords,
      formatBookmarkLines(bookmarks),
    );
    return buildAnalysisResult(segments, true, analysis, { blockedChunks });
  } catch (error) {
    console.error("[merge-material] job failed", { jobId, error });
    throw new Error(describeGeminiError(error));
  } finally {
    // Only Gemini's temporary copies — the blobs themselves are the session's
    // stored reference files and stay for the next re-analysis.
    await Promise.all(uploadedReferences.map((file) => deleteUploadedFile(ai, file)));
  }
}

export async function POST(request: Request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "서버에 GEMINI_API_KEY가 설정되어 있지 않습니다. .env.local을 확인해주세요." },
      { status: 500 },
    );
  }
  if (!isRedisConfigured()) {
    return NextResponse.json(
      { error: "Redis 스토리지가 연결되어 있지 않습니다. Vercel 프로젝트에 Redis 통합을 연결한 뒤 다시 시도해주세요." },
      { status: 503 },
    );
  }

  let body: MergeRequestBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "요청 본문을 읽을 수 없습니다." }, { status: 400 });
  }

  const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : null;
  if (!sessionId) {
    return NextResponse.json({ error: "세션 정보가 전달되지 않았습니다." }, { status: 400 });
  }

  const scriptOnly = body.scriptOnly === true;
  const referenceBlobs = Array.isArray(body.referenceBlobs)
    ? body.referenceBlobs.map(parseBlobRef).filter((ref): ref is BlobRef => ref !== null)
    : [];
  // Explicit either way, so a merge whose uploads went missing fails loudly
  // instead of quietly turning into a script-only run.
  if (scriptOnly && referenceBlobs.length > 0) {
    return NextResponse.json({ error: "스크립트만 재분석할 때는 자료 파일을 함께 보낼 수 없습니다." }, { status: 400 });
  }
  if (!scriptOnly && referenceBlobs.length === 0) {
    return NextResponse.json({ error: "분석에 쓸 자료 파일이 전달되지 않았습니다." }, { status: 400 });
  }
  if (referenceBlobs.length > MAX_REFERENCE_FILES) {
    return NextResponse.json({ error: `자료는 최대 ${MAX_REFERENCE_FILES}개까지만 쓸 수 있습니다.` }, { status: 400 });
  }

  // Script-only means text only — earlier slides aren't sent back in either.
  let slideThumbnails: IncomingSlideThumbnail[] = [];
  if (!scriptOnly) {
    try {
      slideThumbnails = await readSlideThumbnails(body);
    } catch (error) {
      console.error("[merge-material] reading slide thumbnails failed", { sessionId, error });
      return NextResponse.json({ error: "슬라이드 이미지를 읽지 못했습니다. 다시 시도해주세요." }, { status: 400 });
    }
  }
  if (slideThumbnails.length > MAX_SLIDE_THUMBNAILS) {
    return NextResponse.json({ error: `슬라이드는 최대 ${MAX_SLIDE_THUMBNAILS}장까지만 참고할 수 있습니다.` }, { status: 400 });
  }
  const keywords = Array.isArray(body.keywords)
    ? body.keywords.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  const bookmarks: IncomingBookmark[] = Array.isArray(body.bookmarks)
    ? body.bookmarks.filter(
        (item): item is IncomingBookmark =>
          !!item && typeof item.id === "string" && typeof item.label === "string" && typeof item.atMs === "number",
      )
    : [];

  // Cloud copy first (signed in); the browser's copy otherwise.
  let source: "cloud" | "browser" = "cloud";
  let loaded = await loadCloudTranscript(sessionId).catch((error) => {
    console.error("[merge-material] reading cloud transcript failed", { sessionId, error });
    return null;
  });
  if (!loaded) {
    const fromBody = Array.isArray(body.transcript) ? body.transcript.filter(isTranscriptSegment) : [];
    if (fromBody.length > 0) {
      source = "browser";
      loaded = { transcript: fromBody };
    }
  }
  if (!loaded) {
    return NextResponse.json(
      {
        error: scriptOnly
          ? "이 노트의 음성 인식 스크립트를 찾을 수 없어 다시 분석할 수 없습니다. 먼저 녹음을 분석해주세요."
          : "이 노트의 음성 인식 스크립트를 찾을 수 없어 병합할 수 없습니다. 먼저 녹음을 분석해주세요.",
      },
      { status: 404 },
    );
  }

  const jobId = crypto.randomUUID();
  await writeJobRecord(jobId, {
    status: "processing",
    createdAt: Date.now(),
    stage: scriptOnly ? SCRIPT_ONLY_STAGE : MERGE_STAGE,
  });
  const { transcript, blockedChunks } = loaded;

  after(async () => {
    try {
      // Bounded by maxDuration — lets optional steps (continuing a cut-off
      // note, lib/noteCompletion.ts) skip themselves when time is short.
      const result = await runWithJobDeadline(maxDuration, () =>
        runMergeJob(
          apiKey,
          jobId,
          transcript,
          blockedChunks,
          referenceBlobs,
          slideThumbnails,
          keywords,
          bookmarks,
        ),
      );
      await writeJobRecord(jobId, { status: "completed", createdAt: Date.now(), result });
    } catch (error) {
      await writeJobRecord(jobId, {
        status: "error",
        createdAt: Date.now(),
        error: error instanceof Error ? error.message : scriptOnly ? "스크립트 재분석에 실패했습니다." : "자료 병합 분석에 실패했습니다.",
      });
    }
  });

  return NextResponse.json({ jobId, transcriptSource: source });
}
