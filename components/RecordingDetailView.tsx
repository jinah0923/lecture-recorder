"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioPlayer } from "@/components/AudioPlayer";
import { BookmarkManager } from "@/components/BookmarkManager";
import { CategoryBadgeSelect } from "@/components/CategoryBadgeSelect";
import { CollapsibleCard } from "@/components/CollapsibleCard";
import { KeywordTagInput } from "@/components/KeywordTagInput";
import { MergeMaterialModal } from "@/components/MergeMaterialModal";
import { PolicyBlockedModal } from "@/components/PolicyBlockedModal";
import { ReattachAudioPrompt } from "@/components/ReattachAudioPrompt";
import { ReferenceDocDropzone } from "@/components/ReferenceDocDropzone";
import { ReviewPanel } from "@/components/ReviewPanel";
import {
  OPENAI_MAX_UNSPLIT_BYTES,
  POLL_TIMEOUT_MESSAGE,
  checkSttCheckpoint,
  clearStoredMergeJob,
  fetchOpenAiEngineStatus,
  clearStoredJobId,
  getStoredJobId,
  getStoredMergeJob,
  pollJobUntilDone,
  setStoredJobId,
  setStoredMergeJob,
  startAnalysisJob,
  startMergeMaterialJob,
} from "@/lib/analysisJob";
import { probeAudioDurationMs } from "@/lib/audio";
import { CHUNK_DURATION_MS, shouldChunk, splitAudioInBrowser } from "@/lib/audioChunking";
import { transcribeInPieces } from "@/lib/chunkedTranscription";
import { describeBlockedChunks, parseProhibitedContentError } from "@/lib/geminiMessages";
import {
  cacheAudioBlob,
  deleteCachedAudioBlob,
  loadCachedAudioBlob,
  loadSessionById,
  loadSlideImages,
  saveSession,
  saveSlideImages,
} from "@/lib/db";
import { formatDateTime, formatFileSize } from "@/lib/format";
import type { UploadedBlobRef } from "@/lib/blobUpload";
import { purgeSessionBlobs, uploadFileToBlob, uploadSlideThumbnails } from "@/lib/blobUpload";
import type { StoredMergeJob } from "@/lib/analysisJob";
import { buildSlideThumbnails, extractPdfSlides, extractPdfText } from "@/lib/pdfSlides";
import { toFriendlyErrorMessage } from "@/lib/friendlyErrors";
import { pushLocalSessions } from "@/lib/sync";
import { extractChangedTerms, replaceAllOccurrences } from "@/lib/termDiff";
import { replaceAllInMarkdown, replaceAllInText } from "@/lib/transcriptReplace";
import type { ReplaceAllRequest, ReplaceAllResult, ReplaceAllUndoResult } from "@/lib/transcriptReplace";
import type {
  AiResult,
  AnalysisEngine,
  Bookmark,
  ChecklistItem,
  LectureSession,
  NoteSnapshot,
  ReferenceDocument,
  SessionAudio,
  SlideImage,
  StoredReferenceFile,
  TranscriptSegment,
  UserApprovedFallbackReason,
} from "@/lib/types";

const MERGE_PROGRESS_TEXT = "녹음 스크립트와 참고 자료를 병합하여 단권화 중입니다...";
const SCRIPT_ONLY_PROGRESS_TEXT = "기존 녹음 스크립트만으로 강의노트를 다시 만드는 중입니다...";
// Kept + newly added files together (MAX_REFERENCE_FILES in app/api/merge-material).
const MAX_MERGE_FILES = 8;

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function toNoteSnapshot(result: AiResult, reason: NoteSnapshot["reason"]): NoteSnapshot {
  return {
    summary: result.summary,
    lectureNote: result.lectureNote,
    checklist: result.checklist,
    savedAt: Date.now(),
    reason,
  };
}

function toStoredReferenceFile(
  uploaded: UploadedBlobRef,
  size: number,
  slidePages?: StoredReferenceFile["slidePages"],
): StoredReferenceFile {
  return {
    id: crypto.randomUUID(),
    fileName: uploaded.fileName,
    mimeType: uploaded.mimeType,
    size,
    url: uploaded.url,
    uploadedAt: Date.now(),
    ...(slidePages ? { slidePages } : {}),
  };
}

function toBlobRef(file: StoredReferenceFile): UploadedBlobRef {
  return { url: file.url, fileName: file.fileName, mimeType: file.mimeType };
}

const PROGRESS_STAGES = ["서버 분석 요청 중...", "음성 인식(STT) 진행 중...", "AI 요약 생성 중..."];
// Matches TranscriptPanel's own debounce so a script edit lands in IndexedDB
// ~300ms after the user stops typing, not 300ms + a second, longer debounce
// stacked on top.
const AUTOSAVE_DEBOUNCE_MS = 300;

type RecordingDetailViewProps = {
  sessionId: string;
  categories: string[];
  onCategoryCreated: (name: string) => void;
  onBack: () => void;
  onSessionSaved: () => void;
  /** Hot handoff from NewRecordingView — audio still in memory, not yet re-downloaded from disk. */
  initialAudio?: SessionAudio;
};

export function RecordingDetailView({
  sessionId,
  categories,
  onCategoryCreated,
  onBack,
  onSessionSaved,
  initialAudio,
}: RecordingDetailViewProps) {
  const [hydrated, setHydrated] = useState(false);
  const [notFound, setNotFound] = useState(false);

  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [category, setCategory] = useState("일반");
  const [title, setTitle] = useState("");
  const [createdAt, setCreatedAt] = useState(() => Date.now());
  const [durationMs, setDurationMs] = useState(0);
  const [audioFileName, setAudioFileName] = useState("");
  const [audioMimeType, setAudioMimeType] = useState("");
  // Always null in practice — the list this view is reached from already
  // filters out trashed sessions (see lib/db.ts's listSessions) — but still
  // tracked and round-tripped here rather than hard-coded, so an autosave
  // triggered by some other path can never silently clear a session's trash
  // state just because this component doesn't know about it.
  const [deletedAt, setDeletedAt] = useState<number | null>(null);
  // Round-tripped for the same reason as deletedAt above — an autosave from
  // this component must never silently reset a session's drag-to-reorder
  // position back to some default just because this view doesn't otherwise
  // care about ordering (see components/CategoryListView.tsx).
  const [sortOrder, setSortOrder] = useState<number>(() => Date.now());
  const [aiResult, setAiResult] = useState<AiResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState("");
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  // Separate from analyzeError's inline box (which keeps whatever specific
  // message the server/poll-timeout actually produced) — this is
  // specifically the attention-grabbing, generically-worded toast requested
  // for "polling gave up on this job" (either it timed out or the server
  // reported a real failure), auto-dismissing rather than staying pinned to
  // the analyze button the way analyzeError does.
  const [pollFailureToast, setPollFailureToast] = useState<string | null>(null);
  const pollFailureToastTimerRef = useRef<number | null>(null);
  // Set instead of the toast when Gemini refused the content outright
  // (PROHIBITED_CONTENT) — detail is where it happened, e.g. which chunk.
  const [policyBlock, setPolicyBlock] = useState<{ detail: string } | null>(null);
  // Whether a prior analysis attempt for this session already completed
  // STAGE 1 (STT) server-side and has it checkpointed (see route.ts's
  // SttCheckpoint) — drives the "이어서 분석 재개하기" button label and lets
  // handleAnalyze skip re-uploading audio entirely. Rechecked on mount and
  // again after any failed attempt (a fresh checkpoint may have just been
  // written during that very attempt's STT phase before it failed at
  // stage 2).
  const [hasSttCheckpoint, setHasSttCheckpoint] = useState(false);
  // Analysis always runs on Gemini. Only after a Gemini run fails does the
  // card offer an explicit "re-analyze with OpenAI" button — the switch
  // happens solely when the user clicks it, never automatically.
  // fallbackOffer: why the last Gemini run failed ("policy" =
  // PROHIBITED_CONTENT), or null when no retry should be offered.
  const [fallbackOffer, setFallbackOffer] = useState<UserApprovedFallbackReason | null>(null);
  // null until the server says whether it has OPENAI_API_KEY — no key, no button.
  const [openAiConfigured, setOpenAiConfigured] = useState<boolean | null>(null);
  // Engine of the job being polled, and the reason an OpenAI retry was
  // approved with — so an OpenAI retry that itself fails keeps offering the
  // same button instead of reverting to Gemini.
  const runningEngineRef = useRef<AnalysisEngine>("gemini");
  const approvedReasonRef = useRef<UserApprovedFallbackReason>("error");

  const [keywords, setKeywords] = useState<string[]>([]);
  const [referenceFileNames, setReferenceFileNames] = useState<string[]>([]);
  // The reference files kept in Blob storage for re-analysis (see
  // StoredReferenceFile) — every "자료 추가해서 다시 분석" uses them again.
  const [referenceFiles, setReferenceFiles] = useState<StoredReferenceFile[]>([]);
  // "↩ 직전 노트로 되돌리기": the note before the last re-analysis or
  // deep-dive save (one slot, see NoteSnapshot).
  const [previousNote, setPreviousNote] = useState<NoteSnapshot | undefined>(undefined);
  // The in-memory documents picked for the first analysis. Up to
  // MAX_REFERENCE_DOCUMENTS (see ReferenceDocDropzone) for this session.
  const [referenceDocs, setReferenceDocs] = useState<ReferenceDocument[]>([]);

  // Unlike referenceDocs' blobs, the rendered slide images ARE persisted
  // (their own IndexedDB store, see lib/db.ts) — they need to still be
  // there when the user reopens this session later, long after the PDF
  // itself is gone from memory.
  const [slideImages, setSlideImages] = useState<SlideImage[]>([]);
  const [isExtractingSlides, setIsExtractingSlides] = useState(false);
  const slideImagesMap = useMemo(
    () => new Map(slideImages.map((slide) => [slide.page, slide.dataUrl])),
    [slideImages],
  );

  // The audio Blob itself lives only in memory here — handed off fresh from
  // NewRecordingView, re-attached by the user, or auto-recovered from the
  // IndexedDB audio cache below (see the recovery effect) — but a copy is
  // also cached to IndexedDB (cacheAudioBlob) so a refresh or a
  // backgrounded-tab kill mid-analysis can restore it here automatically
  // instead of forcing ReattachAudioPrompt. The cache is temporary, not a
  // permanent audio store — it's cleared once analysis fully completes
  // (resumeJobPolling) or the session is permanently deleted.
  const [localAudio, setLocalAudio] = useState<SessionAudio | null>(initialAudio ?? null);

  // Caches the hot-handoff audio (a brand new recording/upload just
  // finished in NewRecordingView) the moment this view mounts with it — see
  // the localAudio comment above. Deliberately run once on mount only
  // (empty deps): initialAudio is a one-shot handoff from the parent, not
  // something this effect should react to changing again later.
  useEffect(() => {
    if (initialAudio) {
      cacheAudioBlob(sessionId, initialAudio).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-recovery: if this session has no audio in memory (e.g. a refresh
  // wiped React state, or the tab was backgrounded/reclaimed mid-analysis),
  // try restoring it from the IndexedDB cache before ever falling back to
  // ReattachAudioPrompt. Guarded on !localAudio so this can't clobber a
  // hot handoff or a just-reattached file, and only runs after hydration so
  // it doesn't race the session-load effect above.
  useEffect(() => {
    if (!hydrated || notFound || localAudio) return;
    let cancelled = false;
    loadCachedAudioBlob(sessionId).then((cached) => {
      if (!cancelled && cached) setLocalAudio(cached);
    });
    return () => {
      cancelled = true;
    };
  }, [hydrated, notFound, localAudio, sessionId]);

  const audioRef = useRef<HTMLAudioElement>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  const [syncToast, setSyncToast] = useState<string | null>(null);
  const syncToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (syncToastTimerRef.current) window.clearTimeout(syncToastTimerRef.current);
      if (pollFailureToastTimerRef.current) window.clearTimeout(pollFailureToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadSessionById(sessionId).then((session) => {
      if (cancelled) return;
      if (!session) {
        setNotFound(true);
        setHydrated(true);
        return;
      }
      setTitle(session.title);
      setCategory(session.category);
      setCreatedAt(session.createdAt);
      setDurationMs(session.durationMs);
      setAudioFileName(session.audioFileName);
      setAudioMimeType(session.audioMimeType);
      setDeletedAt(session.deletedAt ?? null);
      setSortOrder(session.sortOrder ?? session.updatedAt);
      setBookmarks(session.bookmarks);
      setKeywords(session.keywords ?? []);
      // A session saved before multi-file support only has the old singular
      // referenceFileName string — fall back to wrapping that in an array.
      const legacySession = session as LectureSession & { referenceFileName?: string };
      setReferenceFileNames(
        session.referenceFileNames ?? (legacySession.referenceFileName ? [legacySession.referenceFileName] : []),
      );
      setReferenceFiles(session.referenceFiles ?? []);
      setPreviousNote(session.previousNote);
      setAiResult(session.aiResult);
      setHydrated(true);
    });
    loadSlideImages(sessionId).then((images) => {
      if (!cancelled) setSlideImages(images);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  // Checks whether a prior attempt already checkpointed STAGE 1 (STT) for
  // this session server-side — see hasSttCheckpoint's declaration above.
  // Exposed as a stable callback so resumeJobPolling's failure handler can
  // re-invoke it after an attempt fails (a checkpoint may have just been
  // written during that very attempt, before it failed at stage 2).
  const refreshCheckpointStatus = useCallback(async () => {
    const has = await checkSttCheckpoint(sessionId, "gemini");
    setHasSttCheckpoint(has);
  }, [sessionId]);

  useEffect(() => {
    let cancelled = false;
    void fetchOpenAiEngineStatus().then(({ configured }) => {
      if (!cancelled) setOpenAiConfigured(configured);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated || notFound || aiResult) return;
    refreshCheckpointStatus();
  }, [hydrated, notFound, aiResult, refreshCheckpointStatus]);

  // Shared by the debounced autosave below and by resumeJobPolling (which
  // needs to persist a job's result immediately, not debounced) — both just
  // want "the current session, optionally with some fields overridden"
  // without duplicating this field list in two places.
  const buildSessionSnapshot = useCallback(
    (overrides?: Partial<LectureSession>): LectureSession => ({
      id: sessionId,
      createdAt,
      updatedAt: Date.now(),
      category,
      title: title || "제목 없는 강의",
      durationMs,
      audioFileName,
      audioMimeType,
      deletedAt,
      sortOrder,
      bookmarks,
      keywords,
      referenceFileNames,
      referenceFiles,
      aiResult,
      ...(previousNote ? { previousNote } : {}),
      ...overrides,
    }),
    [
      sessionId,
      createdAt,
      category,
      title,
      durationMs,
      audioFileName,
      audioMimeType,
      deletedAt,
      sortOrder,
      bookmarks,
      keywords,
      referenceFileNames,
      referenceFiles,
      aiResult,
      previousNote,
    ],
  );

  // Always the newest buildSessionSnapshot, for long async flows (a merge
  // re-analysis can run for minutes) that must save the session as it is
  // when they finish, not as it was when they started.
  const latestSnapshotRef = useRef(buildSessionSnapshot);
  latestSnapshotRef.current = buildSessionSnapshot;

  // Persist metadata edits — never the audio blob, preserving createdAt.
  // Debounced so rapid edits (e.g. typing in the title) don't trigger an
  // IndexedDB write on every keystroke; saves once input settles. On unmount
  // (e.g. navigating away before the debounce fires), flush immediately
  // instead of dropping the pending edit.
  const pendingSaveRef = useRef<LectureSession | null>(null);

  useEffect(() => {
    if (!hydrated || notFound) return;
    const session = buildSessionSnapshot();
    pendingSaveRef.current = session;
    const timer = window.setTimeout(() => {
      pendingSaveRef.current = null;
      saveSession(session).then(onSessionSaved).catch(() => {});
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [hydrated, notFound, buildSessionSnapshot, onSessionSaved]);

  useEffect(() => {
    return () => {
      if (pendingSaveRef.current) {
        saveSession(pendingSaveRef.current).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (!localAudio?.blob) {
      setAudioUrl(null);
      return;
    }
    const url = URL.createObjectURL(localAudio.blob);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [localAudio?.blob]);

  function handleCreateAndSelectCategory(name: string) {
    onCategoryCreated(name);
    setCategory(name);
  }

  function isPdfDocument(doc: ReferenceDocument): boolean {
    return doc.mimeType === "application/pdf" || doc.name.toLowerCase().endsWith(".pdf");
  }

  // Extracting slide images is a nice-to-have on top of analysis, not a
  // precondition for it — a failure on any one PDF (corrupt file, browser
  // lacking canvas/WebP support, etc.) is swallowed rather than blocking the
  // attach, and the lecture note still generates fine without slide photos.
  // Re-run in full against the current attachment list on every add/remove
  // (rather than diffing) — page numbers are offset per PDF so a `slide_X`
  // placeholder stays globally unique even across multiple decks.
  async function refreshSlideImages(docs: ReferenceDocument[]) {
    const pdfDocs = docs.filter(isPdfDocument);
    if (pdfDocs.length === 0) {
      setSlideImages([]);
      await saveSlideImages(sessionId, []);
      return;
    }
    setIsExtractingSlides(true);
    try {
      const allSlides: SlideImage[] = [];
      let pageOffset = 0;
      for (const doc of pdfDocs) {
        const slides = await extractPdfSlides(doc.blob);
        for (const slide of slides) {
          allSlides.push({ page: slide.page + pageOffset, dataUrl: slide.dataUrl });
        }
        pageOffset += slides.length;
      }
      setSlideImages(allSlides);
      await saveSlideImages(sessionId, allSlides);
    } catch (error) {
      console.error("슬라이드 이미지 추출 실패:", error);
      setSlideImages([]);
    } finally {
      setIsExtractingSlides(false);
    }
  }

  async function handleReferenceDocsChange(nextDocs: ReferenceDocument[]) {
    setReferenceDocs(nextDocs);
    await refreshSlideImages(nextDocs);
  }

  async function handleRemoveReferenceDoc(index: number) {
    const nextDocs = referenceDocs.filter((_, i) => i !== index);
    setReferenceDocs(nextDocs);
    await refreshSlideImages(nextDocs);
  }

  async function handleReattach(file: File) {
    const probedMs = await probeAudioDurationMs(file);
    const audio: SessionAudio = {
      kind: "upload",
      name: file.name,
      sizeLabel: formatFileSize(file.size),
      mimeType: file.type || "audio/webm",
      durationMs: probedMs || durationMs,
      blob: file,
    };
    setLocalAudio(audio);
    await cacheAudioBlob(sessionId, audio).catch(() => {});
  }

  // Stable identities (useCallback) for everything handed down to
  // ReviewPanel/TranscriptPanel — the script editor keeps its own local
  // edit/focus state, so a prop reference that churns on every unrelated
  // parent render (e.g. typing in the title) would still be harmless, but
  // stability here avoids that extra re-render churn.
  const seekTo = useCallback((ms: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = ms / 1000;
    void el.play();
  }, []);

  const getCurrentTimeMs = useCallback(() => {
    const el = audioRef.current;
    return el ? Math.floor(el.currentTime * 1000) : null;
  }, []);

  // Guards against resumeJobPolling starting a second, concurrent poll loop
  // for the same job — its identity changes whenever the session snapshot
  // it closes over does (title edits, bookmark changes, etc. — see
  // buildSessionSnapshot), which would otherwise re-trigger the mount
  // recovery effect below mid-poll.
  const isPollingRef = useRef(false);

  // Picks up an already-started job by id — used both right after
  // handleAnalyze kicks one off and, on mount, to resume one that was still
  // running when this session was last closed or backgrounded (see the
  // recovery effect below). Polling is stateless from this component's
  // point of view: every tick just asks Redis for the job's current status,
  // so it behaves identically whether it's been watching the whole time or
  // just started checking in after the job already finished.
  const resumeJobPolling = useCallback(
    async (jobId: string) => {
      if (isPollingRef.current) return;
      isPollingRef.current = true;
      setIsAnalyzing(true);
      setAnalyzeError(null);
      let stageIndex = 0;
      setAnalyzeProgress(PROGRESS_STAGES[0]);
      try {
        const result = await pollJobUntilDone(jobId, (status) => {
          // A chunked job (route.ts's runChunkedAnalysisJob, for long
          // recordings) reports real progress text ("청크 2/5 처리
          // 중...") — prefer that verbatim when present; otherwise fall
          // back to cycling through the generic fixed stages as before.
          if (status.status === "processing" && status.stage) {
            setAnalyzeProgress(status.stage);
            return;
          }
          stageIndex = Math.min(stageIndex + 1, PROGRESS_STAGES.length - 1);
          setAnalyzeProgress(PROGRESS_STAGES[stageIndex]);
        });
        clearStoredJobId(sessionId);
        const nextAiResult: AiResult = {
          transcript: result.transcript ?? [],
          fullText: result.fullText ?? "",
          summary: result.summary ?? "",
          lectureNote: result.lectureNote ?? "",
          checklist: result.checklist ?? [],
          ...(result.blockedChunks?.length ? { blockedChunks: result.blockedChunks } : {}),
          ...(result.engine === "openai" ? { engine: "openai" as const } : {}),
          ...(result.userApprovedFallback ? { userApprovedFallback: result.userApprovedFallback } : {}),
        };
        setAiResult(nextAiResult);
        // The job succeeded but skipped what Gemini refused — say so right
        // away, not only in the banner above the note.
        if (result.blockedChunks?.length) {
          const message = describeBlockedChunks(result.blockedChunks);
          setPollFailureToast(message);
          if (pollFailureToastTimerRef.current) window.clearTimeout(pollFailureToastTimerRef.current);
          pollFailureToastTimerRef.current = window.setTimeout(() => setPollFailureToast(null), 10000);
        }

        // Saved immediately here rather than left to the debounced autosave
        // effect above — that effect only fires ~300ms after this render
        // commits, and if the user navigates away in that window the
        // pending write flushes to IndexedDB on unmount but never reaches
        // the cloud. A job finishing is exactly the moment the result needs
        // to be durable and synced, not just eventually so.
        const session = buildSessionSnapshot({ aiResult: nextAiResult });
        await saveSession(session);
        onSessionSaved();
        // Analysis is fully done — the cached audio (and the server-side
        // STT checkpoint, already deleted server-side on success) have no
        // remaining purpose, so free the IndexedDB space now rather than
        // leaving a 완전 종료된 session's audio sitting there indefinitely.
        await deleteCachedAudioBlob(sessionId).catch(() => {});
        setHasSttCheckpoint(false);
        // Explicit, not just piggybacked on the parent's own refreshAll()
        // — fails silently when signed out, since cloud sync is opt-in via
        // Google login (see lib/sync.ts); a real push when signed in.
        await pushLocalSessions().catch(() => {});
      } catch (error) {
        clearStoredJobId(sessionId);
        const message = toFriendlyErrorMessage(error instanceof Error ? error.message : "분석 중 알 수 없는 오류가 발생했습니다.");
        setAnalyzeError(message);
        // Covers both ways this can fail: pollJobUntilDone's own MAX_POLL_MS
        // timeout (message is POLL_TIMEOUT_MESSAGE) and the server writing an
        // "error" job record — in which case the message is the server's
        // actual reason (Gemini quota, block reason, ...; see lib/gemini.ts),
        // shown as-is rather than collapsed into one generic message.
        const blocked = parseProhibitedContentError(message);
        setFallbackOffer(runningEngineRef.current === "gemini" ? (blocked ? "policy" : "error") : approvedReasonRef.current);
        if (blocked) {
          setPolicyBlock(blocked);
        } else {
          setPollFailureToast(message);
          if (pollFailureToastTimerRef.current) window.clearTimeout(pollFailureToastTimerRef.current);
          pollFailureToastTimerRef.current = window.setTimeout(
            () => setPollFailureToast(null),
            message === POLL_TIMEOUT_MESSAGE ? 5000 : 10000,
          );
        }
        // A checkpoint may have just been written server-side during THIS
        // very attempt's STT phase, moments before it failed at stage 2 —
        // recheck so the button immediately offers "이어서 분석 재개하기"
        // instead of requiring a reload to notice.
        await refreshCheckpointStatus();
      } finally {
        isPollingRef.current = false;
        setIsAnalyzing(false);
        setAnalyzeProgress("");
      }
    },
    [sessionId, buildSessionSnapshot, onSessionSaved, refreshCheckpointStatus],
  );

  // engine "openai" only ever comes from the retry button the user clicks
  // after a Gemini failure (handleOpenAiRetry), with the reason they saw.
  async function handleAnalyze(engine: AnalysisEngine = "gemini", approvedReason?: UserApprovedFallbackReason) {
    if (isAnalyzing) return;
    if (engine === "gemini" && !hasSttCheckpoint && !localAudio?.blob) return;

    runningEngineRef.current = engine;
    if (approvedReason) approvedReasonRef.current = approvedReason;
    setIsAnalyzing(true);
    setAnalyzeError(null);
    setFallbackOffer(null);

    try {
      // Each engine keeps its own STT checkpoint (lib/analysisPipeline.ts) —
      // a Gemini transcript is never fed to OpenAI or vice versa.
      const resumeFromCheckpoint = engine === "openai" ? await checkSttCheckpoint(sessionId, "openai") : hasSttCheckpoint;
      if (!resumeFromCheckpoint && !localAudio?.blob) {
        throw new Error("OpenAI로 다시 분석하려면 오디오 파일을 다시 불러와주세요.");
      }
      // Audio (and any reference docs) upload straight from this browser to
      // Vercel Blob storage — never through our own backend — which is what
      // actually avoids Vercel's 4.5MB request-body cap for a 50+ minute
      // recording (a direct browser upload to Gemini's own Files API was
      // tried first and rejected outright by Google's endpoint — no CORS
      // support). Only the resulting blob references (small JSON) get sent
      // to /api/transcribe-and-summarize below. See lib/blobUpload.ts.
      //
      // Skipped entirely when a STAGE 1 checkpoint already exists for this
      // session (hasSttCheckpoint) — the server never touches the original
      // audio on a checkpoint resume (see route.ts's
      // runAnalysisOnlyFromCheckpoint), so uploading it here would just be
      // wasted bandwidth/time, and this also means "이어서 분석 재개하기"
      // works even if localAudio was never recovered (IndexedDB cache lost
      // too, no reattach yet) — resuming genuinely doesn't need it.
      let audioBlob: UploadedBlobRef | null = null;
      // Only from an older resumed job — long recordings are now transcribed
      // piece by piece below before the job starts.
      const audioChunks: Array<UploadedBlobRef & { startMs: number }> | undefined = undefined;
      if (resumeFromCheckpoint) {
        setAnalyzeProgress("이전 STT 결과를 불러오는 중...");
      } else {
        const audio = localAudio!;
        const audioName = audio.name || "audio";
        const audioMime = audio.mimeType || "audio/webm";
        // Long recordings are split HERE in the browser (ffmpeg.wasm) and
        // each piece uploaded separately — the server never receives the
        // whole file, so no server-side ffmpeg/disk/memory/duration limit
        // applies (see lib/audioChunking.ts).
        const effectiveDurationMs = durationMs || audio.durationMs;
        // Whisper (OpenAI engine) takes at most 25MB per file, so a short but
        // large recording is split for it too.
        const needsSplit =
          shouldChunk(effectiveDurationMs) ||
          (engine === "openai" && audio.blob.size > OPENAI_MAX_UNSPLIT_BYTES);
        if (needsSplit) {
          setAnalyzeProgress("오디오 분할 준비 중...");
          const pieces = await splitAudioInBrowser(
            audio.blob,
            audioName,
            audioMime,
            effectiveDurationMs,
            (done, total) => setAnalyzeProgress(`오디오 분할 중 (${Math.min(done + 1, total)}/${total})...`),
          );
          // Each ~10-minute piece is transcribed by its own request, one at a
          // time (own 300s budget each), stitched, and stored server-side as
          // this session's STT checkpoint — the analysis job started below
          // then goes straight to writing the note.
          await transcribeInPieces({
            engine,
            sessionId,
            pieces,
            durationMs: effectiveDurationMs,
            fingerprint: `${audioName}:${audio.blob.size}:${effectiveDurationMs}:${CHUNK_DURATION_MS}`,
            keywords,
            onProgress: setAnalyzeProgress,
          });
          setHasSttCheckpoint(true);
        } else {
          setAnalyzeProgress("오디오 업로드 중...");
          audioBlob = await uploadFileToBlob(audio.blob, audioName, audioMime, (fraction) =>
            setAnalyzeProgress(`오디오 업로드 중... (${Math.round(fraction * 100)}%)`),
          );
        }
      }

      if (referenceDocs.length > 0) {
        setReferenceFileNames(referenceDocs.map((doc) => doc.name));
      }

      // From here the actual analysis is an async job on the server (see
      // app/api/transcribe-and-summarize/route.ts) — this request just
      // starts it and gets back a jobId immediately. The app never holds a
      // connection open for the several-minute Gemini run itself, which is
      // what makes this safe against a mobile browser backgrounding or
      // reclaiming the tab mid-analysis (the previous SSE-streaming
      // approach was still vulnerable to that: the client connection itself
      // gets suspended by the OS, independent of anything the server does).
      let jobId: string;
      if (engine === "openai") {
        // The OpenAI engine reads reference PDFs/text files as text (labelled
        // with the same global page numbers as slideImages, so the note's
        // ![슬라이드 N](slide_N) placeholders still resolve) and only uploads
        // image references.
        const referenceTexts: Array<{ fileName: string; text: string }> = [];
        const referenceImages: UploadedBlobRef[] = [];
        let pageOffset = 0;
        for (let index = 0; index < referenceDocs.length; index++) {
          const doc = referenceDocs[index];
          setAnalyzeProgress(`참고자료 준비 중... (${index + 1}/${referenceDocs.length})`);
          if (isPdfDocument(doc)) {
            const pages = await extractPdfText(doc.blob);
            const text = pages
              .map((pageText, pageIndex) => `[슬라이드 ${pageOffset + pageIndex + 1}]\n${pageText || "(텍스트 없음)"}`)
              .join("\n\n");
            referenceTexts.push({ fileName: doc.name, text });
            pageOffset += pages.length;
          } else if (doc.mimeType.startsWith("image/")) {
            referenceImages.push(await uploadFileToBlob(doc.blob, doc.name, doc.mimeType));
          } else {
            referenceTexts.push({ fileName: doc.name, text: await doc.blob.text() });
          }
        }
        setAnalyzeProgress("서버 분석 요청 중...");
        jobId = await startAnalysisJob("openai", {
          sessionId,
          audioBlob,
          audioChunks,
          referenceTexts,
          referenceImages,
          bookmarks,
          keywords,
          fallbackReason: approvedReasonRef.current,
        });
      } else {
        const referenceBlobs: UploadedBlobRef[] = [];
        for (let index = 0; index < referenceDocs.length; index++) {
          const doc = referenceDocs[index];
          setAnalyzeProgress(`참고자료 업로드 중... (${index + 1}/${referenceDocs.length})`);
          referenceBlobs.push(await uploadFileToBlob(doc.blob, doc.name, doc.mimeType));
        }
        // Kept with the session from here on, so a later "자료 추가해서 다시
        // 분석" reuses them without re-uploading. This is the session's whole
        // set for a first analysis, so it replaces any earlier (failed) try.
        if (referenceBlobs.length > 0) {
          const replaced = latestSnapshotRef.current().referenceFiles ?? [];
          setReferenceFiles(
            referenceBlobs.map((uploaded, index) => toStoredReferenceFile(uploaded, referenceDocs[index].blob.size)),
          );
          if (replaced.length > 0) void purgeSessionBlobs([], replaced.map((file) => file.url));
        }
        const slideThumbnails = slideImages.length > 0 ? await buildSlideThumbnails(slideImages) : [];
        if (slideThumbnails.length > 0) setAnalyzeProgress("슬라이드 이미지 업로드 중...");
        const slideThumbnailsBlob = await uploadSlideThumbnails(slideThumbnails);
        setAnalyzeProgress("서버 분석 요청 중...");
        try {
          jobId = await startAnalysisJob("gemini", {
            sessionId,
            audioBlob,
            audioChunks,
            referenceBlobs,
            bookmarks,
            keywords,
            slideThumbnailsBlob,
          });
        } catch (error) {
          // The server deletes the slide file once it reads it; a request
          // that never got there leaves it behind.
          if (slideThumbnailsBlob) void purgeSessionBlobs([], [slideThumbnailsBlob.url]);
          throw error;
        }
      }
      // Persisted before polling starts, not after — if the tab gets
      // backgrounded or closed between these two lines, the job is still
      // recoverable on next open (see the mount effect below).
      setStoredJobId(sessionId, jobId);

      await resumeJobPolling(jobId);
    } catch (error) {
      console.error("분석 시작 실패:", error);
      const message = toFriendlyErrorMessage(error instanceof Error ? error.message : "분석 중 알 수 없는 오류가 발생했습니다.");
      setAnalyzeError(message);
      // Every piece refused by Gemini (piece-by-piece STT) — same modal as a
      // refused analysis job.
      const blocked = parseProhibitedContentError(message);
      if (blocked) {
        setPolicyBlock(blocked);
        if (engine === "gemini") setFallbackOffer("policy");
      }
      // A failed OpenAI retry (e.g. audio not loaded) keeps its button.
      if (engine === "openai") setFallbackOffer(approvedReasonRef.current);
      setIsAnalyzing(false);
      setAnalyzeProgress("");
    }
  }

  function handleOpenAiRetry() {
    const reason = fallbackOffer ?? "error";
    setPolicyBlock(null);
    void handleAnalyze("openai", reason);
  }

  const openAiRetry =
    fallbackOffer && openAiConfigured && !isAnalyzing ? (
      <div className="mt-3">
        <button
          type="button"
          onClick={handleOpenAiRetry}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-3 py-2.5 text-sm font-medium text-indigo-700 transition hover:bg-indigo-50 dark:border-indigo-900 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
        >
          🚀 다른 LLM(OpenAI)으로 우회하여 분석하기
        </button>
        <p className="mt-1.5 break-words text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          누르면 이 녹음을 Gemini 없이 OpenAI(Whisper-1 음성 인식 · gpt-4o-mini 강의노트)로 처음부터 다시 분석해요. 녹음이
          OpenAI로 전송되고 OpenAI 자체 정책이 적용되며, 사용량만큼 요금이 청구돼요. 참고 PDF는 이미지 대신 추출한 텍스트로
          전달돼요.
        </p>
      </div>
    ) : null;

  // ---- "📄 자료 추가해서 다시 분석" (app/api/merge-material) ----
  // Rebuilds the note from the existing transcript plus the session's
  // reference material — the files it already keeps (referenceFiles) and any
  // newly picked ones, added on top rather than replacing them — or from the
  // transcript alone ("자료 없이 스크립트만 재분석"); the recording itself is
  // never re-analyzed. pendingMergeFiles: the new files, null = modal closed.
  // pendingRemovedIds: kept files the user took out for this run.
  const [pendingMergeFiles, setPendingMergeFiles] = useState<File[] | null>(null);
  const [pendingRemovedIds, setPendingRemovedIds] = useState<string[]>([]);
  const [mergeProgress, setMergeProgress] = useState<string | null>(null);
  const isMergingRef = useRef(false);
  const keptMergeFiles = referenceFiles.filter((file) => !pendingRemovedIds.includes(file.id));
  // Names of files from before reference files were kept — listed in the
  // modal so the user knows they have to be added again.
  const unstoredReferenceNames = referenceFileNames.filter(
    (name) => !referenceFiles.some((file) => file.fileName === name),
  );

  const showSyncToast = useCallback((message: string, ms: number) => {
    setSyncToast(message);
    if (syncToastTimerRef.current) window.clearTimeout(syncToastTimerRef.current);
    syncToastTimerRef.current = window.setTimeout(() => setSyncToast(null), ms);
  }, []);

  function handleMergeMaterial() {
    setPendingRemovedIds([]);
    setPendingMergeFiles([]);
  }

  function handleMergeFilesPicked(files: File[]) {
    const current = pendingMergeFiles ?? [];
    if (keptMergeFiles.length + current.length + files.length > MAX_MERGE_FILES) {
      showSyncToast(`자료는 기존 자료를 포함해 최대 ${MAX_MERGE_FILES}개까지 쓸 수 있어요.`, 4000);
      return;
    }
    if (files.some((file) => !isPdfFile(file) && !file.type.startsWith("image/"))) {
      showSyncToast("PDF 또는 이미지 파일만 추가할 수 있어요.", 4000);
      return;
    }
    setPendingMergeFiles([...current, ...files]);
  }

  // Waits for a merge job and applies its result. Also what resumes a merge
  // after a reload (see the effect below), hence everything it records comes
  // from the stored job.
  const pollMergeJob = useCallback(
    async (job: StoredMergeJob) => {
      const { jobId, fileNames } = job;
      if (isMergingRef.current) return;
      isMergingRef.current = true;
      setMergeProgress(fileNames.length > 0 ? MERGE_PROGRESS_TEXT : SCRIPT_ONLY_PROGRESS_TEXT);
      try {
        const result = await pollJobUntilDone(jobId, (status) => {
          if (status.status === "processing" && status.stage) setMergeProgress(status.stage);
        });
        clearStoredMergeJob(sessionId);

        // Only the note, summary and checklist change — the transcript stays
        // this device's own (possibly hand-edited) copy. A checklist item that
        // comes back word-for-word keeps its ✓. The note is now Gemini's, so
        // any OpenAI marker from an earlier analysis no longer applies.
        let nextAiResult: AiResult | null = null;
        let replacedNote: NoteSnapshot | null = null;
        setAiResult((current) => {
          if (!current) return current;
          replacedNote = toNoteSnapshot(current, "reanalysis");
          const doneByText = new Map(current.checklist.map((item) => [item.text, item.done]));
          const merged: AiResult = {
            ...current,
            summary: result.summary ?? current.summary,
            lectureNote: result.lectureNote ?? current.lectureNote,
            checklist: (result.checklist ?? []).map((item) => ({ ...item, done: doneByText.get(item.text) ?? false })),
          };
          delete merged.engine;
          delete merged.userApprovedFallback;
          nextAiResult = merged;
          return merged;
        });
        if (!nextAiResult) return;
        // The run's file set becomes the session's material. A script-only
        // run (or an older stored job without referenceFiles) leaves the
        // kept files alone; an older job adds its names as before.
        const nextReferenceFiles = job.referenceFiles;
        let nextReferenceNames: string[] = [];
        setReferenceFileNames((current) => {
          nextReferenceNames = nextReferenceFiles ? fileNames : Array.from(new Set([...current, ...fileNames]));
          return nextReferenceNames;
        });
        if (nextReferenceFiles) setReferenceFiles(nextReferenceFiles);
        // The note just replaced becomes the one "직전 노트" slot — only now,
        // after success; a failed run leaves both the note and the slot alone.
        const backup = replacedNote as NoteSnapshot | null;
        if (backup) setPreviousNote(backup);

        await saveSession(
          latestSnapshotRef.current({
            aiResult: nextAiResult,
            referenceFileNames: nextReferenceNames,
            ...(nextReferenceFiles ? { referenceFiles: nextReferenceFiles } : {}),
            ...(backup ? { previousNote: backup } : {}),
          }),
        );
        onSessionSaved();
        await pushLocalSessions().catch(() => {});
        if (job.removedUrls && job.removedUrls.length > 0) void purgeSessionBlobs([], job.removedUrls);
        showSyncToast(
          fileNames.length > 0
            ? `✓ 참고 자료 ${fileNames.length}개를 반영해 강의노트를 다시 만들었습니다.`
            : "✓ 녹음 스크립트만으로 강의노트를 다시 만들었습니다.",
          4000,
        );
      } catch (error) {
        clearStoredMergeJob(sessionId);
        // Files newly uploaded for this run aren't part of the session — the
        // user picks them again for the next try — so they aren't kept.
        const keptUrls = new Set((latestSnapshotRef.current().referenceFiles ?? []).map((file) => file.url));
        const orphaned = (job.referenceFiles ?? []).filter((file) => !keptUrls.has(file.url));
        if (orphaned.length > 0) void purgeSessionBlobs([], orphaned.map((file) => file.url));
        const failureLabel = fileNames.length > 0 ? "자료 병합 분석" : "스크립트 재분석";
        const message = toFriendlyErrorMessage(error instanceof Error ? error.message : `${failureLabel}에 실패했습니다.`);
        const blocked = parseProhibitedContentError(message);
        if (blocked) {
          setPolicyBlock(blocked);
        } else {
          setPollFailureToast(`${failureLabel} 실패: ${message}`);
          if (pollFailureToastTimerRef.current) window.clearTimeout(pollFailureToastTimerRef.current);
          pollFailureToastTimerRef.current = window.setTimeout(() => setPollFailureToast(null), 10000);
        }
      } finally {
        isMergingRef.current = false;
        setMergeProgress(null);
      }
    },
    [sessionId, onSessionSaved, showSyncToast],
  );

  // scriptOnly = "자료 없이 스크립트만 재분석": nothing uploaded, no files or
  // slides sent (the kept files stay kept), the server re-runs only the text
  // analysis on the saved transcript. Otherwise the kept files (minus the
  // removed ones) plus the newly picked files are all analyzed together.
  async function runMerge({
    newFiles,
    kept,
    removed,
    scriptOnly,
  }: {
    newFiles: File[];
    kept: StoredReferenceFile[];
    removed: StoredReferenceFile[];
    scriptOnly: boolean;
  }) {
    setPendingMergeFiles(null);
    setPendingRemovedIds([]);
    if (!aiResult || mergeProgress) return;
    const files = scriptOnly ? [] : newFiles;
    const uploadedNow: StoredReferenceFile[] = [];
    try {
      // The server reads the transcript from the cloud copy when signed in —
      // make sure that copy is this device's latest first.
      setMergeProgress("최신 노트를 클라우드에 저장하는 중...");
      await pushLocalSessions().catch(() => {});

      // New PDF pages become slide images numbered after the existing ones,
      // so the new note's ![슬라이드 N](slide_N) placeholders resolve here.
      // Each PDF's page range is recorded so removing it later also drops
      // its slides.
      const slidePagesByFile = new Map<File, StoredReferenceFile["slidePages"]>();
      let allSlides = slideImages;
      const pdfFiles = files.filter(isPdfFile);
      if (pdfFiles.length > 0) {
        setMergeProgress("새 자료의 슬라이드 이미지를 만드는 중...");
        let pageOffset = slideImages.reduce((max, slide) => Math.max(max, slide.page), 0);
        const added: SlideImage[] = [];
        for (const pdf of pdfFiles) {
          const slides = await extractPdfSlides(pdf).catch(() => [] as SlideImage[]);
          for (const slide of slides) added.push({ page: slide.page + pageOffset, dataUrl: slide.dataUrl });
          if (slides.length > 0) slidePagesByFile.set(pdf, { start: pageOffset + 1, end: pageOffset + slides.length });
          pageOffset += slides.length;
        }
        if (added.length > 0) {
          allSlides = [...slideImages, ...added];
          setSlideImages(allSlides);
          await saveSlideImages(sessionId, allSlides);
        }
      }

      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        setMergeProgress(`새 자료 업로드 중... (${index + 1}/${files.length})`);
        const uploaded = await uploadFileToBlob(
          file,
          file.name,
          file.type || (isPdfFile(file) ? "application/pdf" : "image/jpeg"),
        );
        uploadedNow.push(toStoredReferenceFile(uploaded, file.size, slidePagesByFile.get(file)));
      }
      const runFiles = scriptOnly ? [] : [...kept, ...uploadedNow];
      // Slides of removed files are left out (their images stay on this
      // device for the old note's placeholders).
      const removedRanges = removed.flatMap((file) => (file.slidePages ? [file.slidePages] : []));
      const runSlides = allSlides.filter(
        (slide) => !removedRanges.some((range) => slide.page >= range.start && slide.page <= range.end),
      );
      const slideThumbnails = !scriptOnly && runSlides.length > 0 ? await buildSlideThumbnails(runSlides) : [];
      if (slideThumbnails.length > 0) setMergeProgress("슬라이드 이미지 업로드 중...");
      const slideThumbnailsBlob = await uploadSlideThumbnails(slideThumbnails);

      setMergeProgress(scriptOnly ? SCRIPT_ONLY_PROGRESS_TEXT : MERGE_PROGRESS_TEXT);
      let jobId: string;
      try {
        jobId = await startMergeMaterialJob({
          sessionId,
          referenceBlobs: runFiles.map(toBlobRef),
          slideThumbnailsBlob,
          keywords,
          bookmarks,
          transcript: aiResult.transcript,
          ...(scriptOnly ? { scriptOnly: true } : {}),
        });
      } catch (error) {
        // Deleted by the server once read; left behind if it never got there.
        if (slideThumbnailsBlob) void purgeSessionBlobs([], [slideThumbnailsBlob.url]);
        throw error;
      }
      const job: StoredMergeJob = {
        jobId,
        fileNames: runFiles.map((file) => file.fileName),
        ...(scriptOnly ? {} : { referenceFiles: runFiles, removedUrls: removed.map((file) => file.url) }),
      };
      setStoredMergeJob(sessionId, job);
      await pollMergeJob(job);
    } catch (error) {
      console.error("자료 병합 분석 시작 실패:", error);
      setMergeProgress(null);
      // The job never started — files uploaded for it aren't kept.
      if (uploadedNow.length > 0) void purgeSessionBlobs([], uploadedNow.map((file) => file.url));
      const failureLabel = scriptOnly ? "스크립트 재분석" : "자료 병합 분석";
      // Blob upload / request failures arrive raw (e.g. a Vercel 402 or 413).
      const message = toFriendlyErrorMessage(error instanceof Error ? error.message : `${failureLabel}을 시작하지 못했습니다.`);
      setPollFailureToast(`${failureLabel} 실패: ${message}`);
      if (pollFailureToastTimerRef.current) window.clearTimeout(pollFailureToastTimerRef.current);
      pollFailureToastTimerRef.current = window.setTimeout(() => setPollFailureToast(null), 10000);
    }
  }

  // Picks a merge back up after a reload or reopen (see setStoredMergeJob).
  const hasAiResult = !!aiResult;
  useEffect(() => {
    if (!hydrated || notFound || !hasAiResult) return;
    const stored = getStoredMergeJob(sessionId);
    if (stored) void pollMergeJob(stored);
  }, [hydrated, notFound, hasAiResult, sessionId, pollMergeJob]);

  // Recovery: if this session has a job id left over in localStorage (set
  // by handleAnalyze above, cleared once resumeJobPolling reaches a
  // terminal state), resume polling for it on mount — this is what lets a
  // closed or backgrounded tab come back, reopen this session, and safely
  // pick up either the still-processing job or a result that finished while
  // nobody was watching, straight from Redis.
  useEffect(() => {
    if (!hydrated || notFound || aiResult) return;
    const jobId = getStoredJobId(sessionId);
    if (!jobId) return;
    resumeJobPolling(jobId);
  }, [hydrated, notFound, aiResult, sessionId, resumeJobPolling]);

  const updateChecklist = useCallback((nextChecklist: ChecklistItem[]) => {
    setAiResult((current) => (current ? { ...current, checklist: nextChecklist } : current));
  }, []);

  const updateLectureNote = useCallback((nextLectureNote: string) => {
    setAiResult((current) => (current ? { ...current, lectureNote: nextLectureNote } : current));
  }, []);

  // The manual-edit "저장" button's explicit save path — unlike
  // updateLectureNote above (an optimistic state update the debounced
  // autosave effect catches up to ~300ms later), this persists immediately:
  // a deliberate save click deserves the same "don't risk losing it to a
  // navigate-away in that window" treatment resumeJobPolling already gives a
  // finished analysis job, for the exact same reason.
  const saveLectureNoteNow = useCallback(
    async (nextLectureNote: string) => {
      // setAiResult's updater runs synchronously (React computes the next
      // state immediately even though the resulting re-render is deferred),
      // so nextAiResult is already populated by the time setAiResult itself
      // returns below — this is what lets the rest of this function safely
      // await building on top of it, matching resumeJobPolling's own
      // immediate-save shape.
      let nextAiResult: AiResult | null = null;
      setAiResult((current) => {
        if (!current) return current;
        nextAiResult = { ...current, lectureNote: nextLectureNote };
        return nextAiResult;
      });
      if (!nextAiResult) return;
      const session = buildSessionSnapshot({ aiResult: nextAiResult });
      await saveSession(session);
      onSessionSaved();
      await pushLocalSessions().catch(() => {});
    },
    [buildSessionSnapshot, onSessionSaved],
  );

  // "AI 심화 탐구" blocks saved into the note: the note before them goes into
  // the "직전 노트" slot, and the result is saved right away.
  const applyDeepDiveNow = useCallback(
    async (nextLectureNote: string) => {
      let nextAiResult: AiResult | null = null;
      let backup: NoteSnapshot | null = null;
      // setAiResult's updater runs synchronously (see saveLectureNoteNow).
      setAiResult((current) => {
        if (!current) return current;
        backup = toNoteSnapshot(current, "deepDive");
        nextAiResult = { ...current, lectureNote: nextLectureNote };
        return nextAiResult;
      });
      const saved = nextAiResult as AiResult | null;
      const replaced = backup as NoteSnapshot | null;
      if (!saved || !replaced) return;
      setPreviousNote(replaced);
      await saveSession(latestSnapshotRef.current({ aiResult: saved, previousNote: replaced }));
      onSessionSaved();
      await pushLocalSessions().catch(() => {});
    },
    [onSessionSaved],
  );

  // "↩ 직전 노트로 되돌리기": swaps the current note (summary, note,
  // checklist) with the kept one, so pressing it again comes back. The
  // transcript, reference files and everything else stay as they are.
  const revertToPreviousNote = useCallback(async () => {
    const kept = previousNote;
    if (!kept) return;
    let nextAiResult: AiResult | null = null;
    let swapped: NoteSnapshot | null = null;
    setAiResult((current) => {
      if (!current) return current;
      swapped = toNoteSnapshot(current, "revert");
      nextAiResult = { ...current, summary: kept.summary, lectureNote: kept.lectureNote, checklist: kept.checklist };
      return nextAiResult;
    });
    const restored = nextAiResult as AiResult | null;
    const backup = swapped as NoteSnapshot | null;
    if (!restored || !backup) return;
    setPreviousNote(backup);
    await saveSession(latestSnapshotRef.current({ aiResult: restored, previousNote: backup }));
    onSessionSaved();
    showSyncToast("✓ 직전 노트로 되돌렸습니다. 한 번 더 누르면 방금 노트로 돌아가요.", 4000);
    await pushLocalSessions().catch(() => {});
  }, [previousNote, onSessionSaved, showSyncToast]);

  const updateTranscript = useCallback((nextTranscript: TranscriptSegment[]) => {
    setAiResult((current) => (current ? { ...current, transcript: nextTranscript } : current));
  }, []);

  // Writes an aiResult to IndexedDB and the cloud copy right away; true when
  // the cloud push went through (false: signed out or offline — still saved
  // on this device, and it goes up with the next successful sync). Uses the
  // newest snapshot builder, since an undo can run long after the replace.
  const persistAiResultNow = useCallback(
    async (next: AiResult): Promise<boolean> => {
      await saveSession(latestSnapshotRef.current({ aiResult: next }));
      onSessionSaved();
      try {
        await pushLocalSessions();
        return true;
      } catch {
        return false;
      }
    },
    [onSessionSaved],
  );

  // The script's "모두 바꾸기": one change across the whole transcript (and,
  // when asked, the note/summary/checklist too), so it's saved right away
  // rather than left to the debounced autosave — same idea as
  // saveLectureNoteNow below. Returns its own undo.
  const replaceAllNow = useCallback(
    async ({ transcript: nextTranscript, alsoNote }: ReplaceAllRequest): Promise<ReplaceAllResult> => {
      let before: AiResult | null = null;
      let after: AiResult | null = null;
      let noteCount = 0;
      // setAiResult's updater runs synchronously (see saveLectureNoteNow).
      setAiResult((current) => {
        if (!current) return current;
        before = current;
        let next: AiResult = {
          ...current,
          transcript: nextTranscript,
          fullText: nextTranscript.map((segment) => segment.text).join(" ").trim(),
        };
        if (alsoNote) {
          const summary = replaceAllInMarkdown(current.summary, alsoNote.from, alsoNote.to);
          const lectureNote = replaceAllInMarkdown(current.lectureNote, alsoNote.from, alsoNote.to);
          const checklist = current.checklist.map((item) => replaceAllInText(item.text, alsoNote.from, alsoNote.to));
          noteCount = summary.count + lectureNote.count + checklist.reduce((total, item) => total + item.count, 0);
          next = {
            ...next,
            summary: summary.text,
            lectureNote: lectureNote.text,
            checklist: current.checklist.map((item, index) => ({ ...item, text: checklist[index].text })),
          };
        }
        after = next;
        return next;
      });
      const original = before as AiResult | null;
      const replaced = after as AiResult | null;
      if (!original || !replaced) {
        return { savedToCloud: false, noteCount: 0, undo: async () => ({ savedToCloud: false, noteRestored: false }) };
      }
      const savedToCloud = await persistAiResultNow(replaced);

      const undo = async (): Promise<ReplaceAllUndoResult> => {
        let restored: AiResult | null = null;
        let noteRestored = !alsoNote || noteCount === 0;
        setAiResult((current) => {
          if (!current) return current;
          let next: AiResult = { ...current, transcript: original.transcript, fullText: original.fullText };
          // Only when the note is still exactly what the replace produced —
          // otherwise it was edited since, and putting the old text back
          // would throw that edit away.
          const noteUntouched =
            current.summary === replaced.summary &&
            current.lectureNote === replaced.lectureNote &&
            current.checklist.length === replaced.checklist.length &&
            current.checklist.every((item, index) => item.text === replaced.checklist[index].text);
          if (alsoNote && noteCount > 0 && noteUntouched) {
            noteRestored = true;
            next = {
              ...next,
              summary: original.summary,
              lectureNote: original.lectureNote,
              // ✓ marks made since stay.
              checklist: current.checklist.map((item, index) => ({ ...item, text: original.checklist[index]?.text ?? item.text })),
            };
          }
          restored = next;
          return next;
        });
        const result = restored as AiResult | null;
        if (!result) return { savedToCloud: false, noteRestored: false };
        return { savedToCloud: await persistAiResultNow(result), noteRestored };
      };

      return { savedToCloud, noteCount, undo };
    },
    [persistAiResultNow],
  );

  // Global term sync: when a transcript-segment edit turns out to be a real
  // word/term correction (not just whitespace/punctuation), propagate the
  // same find-and-replace to summary/lectureNote/checklist so a name fixed
  // in the script doesn't stay wrong everywhere else it was mentioned.
  // Pure in-memory string ops only (lib/termDiff.ts) — no network/AI call,
  // so this always resolves within the same tick.
  const handleSegmentCommitted = useCallback(
    (oldText: string, newText: string) => {
      const changes = extractChangedTerms(oldText, newText);
      if (changes.length === 0 || !aiResult) return;

      let summary = aiResult.summary;
      let lectureNote = aiResult.lectureNote;
      let checklist = aiResult.checklist;
      let changedAny = false;

      for (const { oldTerm, newTerm } of changes) {
        const nextSummary = replaceAllOccurrences(summary, oldTerm, newTerm);
        const nextLectureNote = replaceAllOccurrences(lectureNote, oldTerm, newTerm);
        const nextChecklist = checklist.map((item) => ({
          ...item,
          text: replaceAllOccurrences(item.text, oldTerm, newTerm),
        }));
        if (
          nextSummary !== summary ||
          nextLectureNote !== lectureNote ||
          nextChecklist.some((item, index) => item.text !== checklist[index].text)
        ) {
          changedAny = true;
        }
        summary = nextSummary;
        lectureNote = nextLectureNote;
        checklist = nextChecklist;
      }

      if (!changedAny) return;

      setAiResult((current) => (current ? { ...current, summary, lectureNote, checklist } : current));

      const changeSummary = changes.map((c) => `'${c.oldTerm}' → '${c.newTerm}'`).join(", ");
      setSyncToast(`✓ 용어 동기화 완료: ${changeSummary} (강의노트·요약본에 자동 반영됨)`);
      if (syncToastTimerRef.current) window.clearTimeout(syncToastTimerRef.current);
      syncToastTimerRef.current = window.setTimeout(() => setSyncToast(null), 2500);
    },
    [aiResult],
  );

  if (!hydrated) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-zinc-400 dark:text-zinc-500">불러오는 중...</div>
    );
  }

  if (notFound) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-sm text-zinc-400 dark:text-zinc-500">
        <p>녹음을 찾을 수 없습니다.</p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center px-1 text-indigo-600 underline dark:text-indigo-400"
        >
          목록으로 돌아가기
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div>
        {/* Icon-only and pinned to the far left, with the title block
            stacked below rather than beside it — same reasoning as
            LectureStudio.tsx's shared header: nothing here should ever be
            able to reach the top-center area where iPadOS floats its Split
            View "..." pill, regardless of how long the recording's title
            gets. */}
        <button
          type="button"
          onClick={onBack}
          aria-label="목록으로 돌아가기"
          title="목록으로 돌아가기"
          className="-ml-1 mb-4 mr-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="녹음 제목"
          className="w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-xl font-semibold tracking-tight text-zinc-900 outline-none transition hover:border-slate-200 focus:border-indigo-300 focus:bg-white dark:text-zinc-100 dark:hover:border-zinc-700 dark:focus:bg-zinc-900"
        />
        <div className="mt-0.5 flex flex-wrap items-center gap-2 px-1">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{formatDateTime(createdAt)}</p>
          <CategoryBadgeSelect
            category={category}
            categories={categories}
            onChange={setCategory}
            onCreateAndSelect={handleCreateAndSelectCategory}
          />
        </div>
        {(keywords.length > 0 || referenceFileNames.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 px-1">
            {keywords.map((word) => (
              <span
                key={word}
                className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
              >
                #{word}
              </span>
            ))}
            {referenceFileNames.map((name) => (
              <span
                key={name}
                className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/40 dark:text-amber-400"
              >
                📎 {name}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Completed results take priority over everything below — shown as
          soon as aiResult exists, regardless of whether this device's audio
          blob (or even a sync from another device) has caught up yet. A
          session analyzed on one device and opened on another before its
          audio is ever re-attached here should still show its summary
          immediately, not hide it behind an audio-reattach prompt. */}
      {aiResult && (
        <ReviewPanel
          title={title || "제목 없는 강의"}
          aiResult={aiResult}
          onSeek={seekTo}
          onUpdateChecklist={updateChecklist}
          onUpdateLectureNote={updateLectureNote}
          onSaveLectureNoteNow={saveLectureNoteNow}
          onApplyDeepDive={applyDeepDiveNow}
          previousNote={previousNote}
          onRevertToPreviousNote={revertToPreviousNote}
          onUpdateTranscript={updateTranscript}
          onReplaceAll={replaceAllNow}
          onSegmentCommitted={handleSegmentCommitted}
          slideImages={slideImagesMap}
          onMergeMaterial={handleMergeMaterial}
          mergeProgress={mergeProgress}
        />
      )}

      {audioUrl && localAudio ? (
        <AudioPlayer
          audioUrl={audioUrl}
          audioBlob={localAudio.blob}
          fileName={audioFileName || localAudio.name || "recording"}
          audioRef={audioRef}
        />
      ) : (
        <ReattachAudioPrompt audioFileName={audioFileName} onFileSelected={handleReattach} />
      )}

      {!aiResult && (
        <div className="flex flex-col gap-3">
          <CollapsibleCard
            title="주요 키워드 / 전문 용어 힌트"
            subtitle="STT 교정에 활용돼요"
            badge={
              keywords.length > 0 ? (
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
                  {keywords.length}
                </span>
              ) : undefined
            }
          >
            <KeywordTagInput keywords={keywords} onChange={setKeywords} />
          </CollapsibleCard>

          <CollapsibleCard
            title="강의안 / 참고자료 첨부"
            subtitle="PDF, TXT, 이미지 강의안 (최대 5개)"
            badge={
              referenceDocs.length > 0 ? (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
                  {referenceDocs.length}개 첨부됨
                </span>
              ) : undefined
            }
          >
            <ReferenceDocDropzone
              documents={referenceDocs}
              onDocumentsChange={handleReferenceDocsChange}
              onRemove={handleRemoveReferenceDoc}
            />
            {isExtractingSlides && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-300 border-t-indigo-500 dark:border-zinc-700" />
                슬라이드 이미지 추출 중...
              </p>
            )}
            {!isExtractingSlides && slideImages.length > 0 && (
              <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">
                🖼️ 슬라이드 {slideImages.length}장 추출 완료
              </p>
            )}
          </CollapsibleCard>
        </div>
      )}

      {!aiResult && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <button
            type="button"
            onClick={() => void handleAnalyze()}
            disabled={isAnalyzing || (!localAudio && !hasSttCheckpoint)}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-indigo-300 dark:disabled:bg-indigo-900"
          >
            {isAnalyzing ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                {analyzeProgress || "분석 중..."}
              </>
            ) : !localAudio && !hasSttCheckpoint ? (
              "오디오를 불러오면 분석할 수 있어요"
            ) : hasSttCheckpoint ? (
              "이어서 분석 재개하기 (STT 완료됨)"
            ) : (
              "AI 분석 및 요약 시작"
            )}
          </button>
          {hasSttCheckpoint && !isAnalyzing && (
            <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">
              ✅ 이전 시도에서 음성 인식(STT)까지는 이미 완료되어 저장되었어요. 다시 눌러도 STT는 재사용되어 크레딧이 중복 소모되지 않아요.
            </p>
          )}
          {analyzeError && (
            <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-950/40 dark:text-red-400">{analyzeError}</p>
          )}
          {openAiRetry}
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        {/* Bookmark edits go through setBookmarks like any other session
            field: the autosave effect writes them to IndexedDB, and
            onSessionSaved pushes the session to the cloud when signed in. */}
        <BookmarkManager
          bookmarks={bookmarks}
          onBookmarksChange={setBookmarks}
          onSeek={seekTo}
          getCurrentTimeMs={getCurrentTimeMs}
          canPlay={!!(audioUrl && localAudio)}
          durationMs={durationMs}
        />
      </section>

      {syncToast && (
        <div className="fixed right-4 top-16 z-50 max-w-sm rounded-xl bg-zinc-900 px-4 py-3 text-sm text-white shadow-lg dark:bg-zinc-800">
          {syncToast}
        </div>
      )}

      {pollFailureToast && (
        <div className="safe-pb fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
          <p className="max-w-md break-words rounded-2xl bg-red-600 px-4 py-3 text-center text-sm text-white shadow-lg dark:bg-red-700">
            {pollFailureToast}
          </p>
        </div>
      )}

      {pendingMergeFiles && (
        <MergeMaterialModal
          keptFiles={keptMergeFiles}
          unstoredNames={unstoredReferenceNames}
          files={pendingMergeFiles}
          onFilesPicked={handleMergeFilesPicked}
          onRemoveKept={(id) => setPendingRemovedIds((current) => [...current, id])}
          onRemoveFile={(index) =>
            setPendingMergeFiles((current) => (current ? current.filter((_file, i) => i !== index) : current))
          }
          onConfirm={() =>
            void runMerge({
              newFiles: pendingMergeFiles,
              kept: keptMergeFiles,
              removed: referenceFiles.filter((file) => pendingRemovedIds.includes(file.id)),
              scriptOnly: false,
            })
          }
          onScriptOnly={() => void runMerge({ newFiles: [], kept: [], removed: [], scriptOnly: true })}
          onCancel={() => {
            setPendingMergeFiles(null);
            setPendingRemovedIds([]);
          }}
        />
      )}

      {policyBlock && (
        <PolicyBlockedModal detail={policyBlock.detail} onClose={() => setPolicyBlock(null)}>
          {openAiRetry}
        </PolicyBlockedModal>
      )}
    </div>
  );
}
