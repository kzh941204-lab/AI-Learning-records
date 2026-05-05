"use client";

import * as React from "react";
import {
  AudioLines,
  Copy,
  Download,
  FileAudio,
  Loader2,
  Mic,
  Pause,
  Pencil,
  Pin,
  Save,
  Sparkles,
  StopCircle,
  Trash2,
  Upload
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import type { FolderRecord, MeetingRecord } from "@/lib/storage";
import {
  createFolder,
  deleteFolder,
  loadFolders,
  renameFolder,
} from "@/lib/storage";

type RecState =
  | "idle"
  | "recording"
  | "stopped"
  | "uploading"
  | "transcribing"
  | "summarizing";

function formatDateTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("zh-CN", { hour12: false });
}

function bytes(n?: number) {
  if (!n && n !== 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function linesToBulletList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*•]\s*/, ""))
    .filter(Boolean);
}

function meetingSummaryToPlainText(s: MeetingRecord["summary"]): string {
  if (!s) return "暂无会议总结。";
  const sm = s as any;
  const lines: string[] = [];
  lines.push("【纪要】");
  lines.push(sm.minutes?.trim() || "（未生成纪要）");
  lines.push("");
  lines.push("【待办】");
  if (Array.isArray(sm.todos) && sm.todos.length) {
    for (const t of sm.todos) lines.push(`- ${t}`);
  } else {
    lines.push("暂无待办");
  }
  lines.push("");
  lines.push("【决策】");
  if (Array.isArray(sm.decisions) && sm.decisions.length) {
    for (const d of sm.decisions) lines.push(`- ${d}`);
  } else {
    lines.push("暂无决策");
  }
  return lines.join("\n");
}

function courseSummaryToPlainText(s: MeetingRecord["summary"]): string {
  if (!s) return "暂无课程总结。";
  const sm = s as any;
  const points: string[] = Array.isArray(sm.keyPoints) ? sm.keyPoints : [];
  const lines: string[] = [];
  lines.push("【重点内容】");
  if (points.length) {
    for (const p of points) lines.push(`- ${p}`);
  } else {
    lines.push("暂无重点内容");
  }
  return lines.join("\n");
}

function recordSummaryToPlainText(record: MeetingRecord): string {
  const type = record.recordType === "course" ? "course" : "meeting";
  return type === "course"
    ? courseSummaryToPlainText(record.summary)
    : meetingSummaryToPlainText(record.summary);
}

async function blobToWav(blob: Blob): Promise<Blob> {
  const arr = await blob.arrayBuffer();

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  const audioCtx: AudioContext = new AudioCtx();

  // Decode the original recording (webm/ogg/mp3/m4a...) then resample to 16kHz mono PCM16 WAV.
  const decoded = await audioCtx.decodeAudioData(arr.slice(0));
  const targetSampleRate = 16000;
  const channels = 1;
  const length = Math.ceil(decoded.duration * targetSampleRate);

  const offline = new OfflineAudioContext(channels, length, targetSampleRate);
  const source = offline.createBufferSource();

  // Downmix to mono (use channel 0 if multiple channels)
  const monoBuffer = offline.createBuffer(
    channels,
    decoded.length,
    decoded.sampleRate
  );
  const ch0 = decoded.getChannelData(0);
  const mono = monoBuffer.getChannelData(0);
  mono.set(ch0);
  source.buffer = monoBuffer;
  source.connect(offline.destination);
  source.start(0);

  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);

  const wav = encodeWavPcm16(samples, targetSampleRate);
  return new Blob([wav], { type: "audio/wav" });
}

export default function HomePage() {
  const [meetings, setMeetings] = React.useState<MeetingRecord[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);

  // Avoid stale-closure bugs in long async chains (recording -> upload -> transcribe -> summarize).
  // Always read the latest meetings state from this ref inside async functions.
  const meetingsRef = React.useRef<MeetingRecord[]>([]);
  React.useEffect(() => {
    meetingsRef.current = meetings;
  }, [meetings]);

  const active = React.useMemo(
    () => meetings.find((m) => m.id === activeId) ?? null,
    [meetings, activeId]
  );

  const [recState, setRecState] = React.useState<RecState>("idle");
  const [err, setErr] = React.useState<string | null>(null);
  const [sumErr, setSumErr] = React.useState<string | null>(null);

  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const chunksRef = React.useRef<BlobPart[]>([]);
  const startedAtRef = React.useRef<number | null>(null);
  const lastAudioByMeetingIdRef = React.useRef<Record<string, Blob>>({});
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const asideRootRef = React.useRef<HTMLElement | null>(null);
  const sidebarInnerRef = React.useRef<HTMLDivElement | null>(null);
  const summarySectionRef = React.useRef<HTMLElement | null>(null);

  const DEBUG_ENDPOINT =
    "http://127.0.0.1:7786/ingest/37c612fc-f9cf-4683-a4f2-ca8e9bf110e2";
  const DEBUG_SESSION_ID = "d30303";
  const DEBUG_RUN_ID = "pre-fix_ui-layout";

  function sendDebugLog(params: {
    hypothesisId: string;
    location: string;
    message: string;
    data?: Record<string, unknown>;
  }) {
    // Avoid any chance of breaking UI by swallowing errors.
    fetch(DEBUG_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Debug-Session-Id": DEBUG_SESSION_ID
      },
      body: JSON.stringify({
        sessionId: DEBUG_SESSION_ID,
        runId: DEBUG_RUN_ID,
        hypothesisId: params.hypothesisId,
        location: params.location,
        message: params.message,
        data: params.data ?? {},
        timestamp: Date.now()
      })
    }).catch(() => {});
  }

  function upsertInState(items: MeetingRecord[], next: MeetingRecord) {
    const idx = items.findIndex((m) => m.id === next.id);
    if (idx >= 0) {
      const copied = [...items];
      copied[idx] = next;
      return copied;
    }
    return [next, ...items];
  }

  async function fetchMeetingsFromCloud() {
    const res = await fetch("/api/meetings", { method: "GET" });
    const json = (await res.json()) as
      | { ok: true; meetings: MeetingRecord[] }
      | { ok: false; error: string };
    if (!res.ok || !json.ok) throw new Error(!json.ok ? json.error : `HTTP ${res.status}`);
    return json.meetings;
  }

  /**
   * 将会议写入云端：仅通过 `fetch('/api/meetings')` 调用服务端。
   * 不在此文件（也不应在前端任何位置）引入或初始化 @alicloud/ots2；
   * Tablestore 访问只发生在 API Route / 服务端代码中。
   */
  async function saveMeetingToCloud(meeting: MeetingRecord) {
    const res = await fetch("/api/meetings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ meeting })
    });
    const json = (await res.json()) as
      | { ok: true; meeting: MeetingRecord }
      | { ok: false; error: string };
    if (!res.ok || !json.ok) throw new Error(!json.ok ? json.error : `HTTP ${res.status}`);
    return json.meeting;
  }

  async function deleteMeetingInCloud(id: string) {
    const res = await fetch(`/api/meetings?id=${encodeURIComponent(id)}`, {
      method: "DELETE"
    });
    const json = (await res.json()) as
      | { ok: true }
      | { ok: false; error: string };
    if (!res.ok || !json.ok) throw new Error(!json.ok ? json.error : `HTTP ${res.status}`);
  }

  async function uploadAudioToCloud(meetingId: string, audio: Blob) {
    const form = new FormData();
    const filename = audio.type.includes("wav") ? "recording.wav" : "recording.webm";
    form.append("file", audio, filename);
    form.append("meetingId", meetingId);
    const res = await fetch("/api/upload-audio", {
      method: "POST",
      body: form
    });
    const json = (await res.json()) as
      | { ok: true; audioUrl: string }
      | { ok: false; error: string };
    if (!res.ok || !json.ok) throw new Error(!json.ok ? json.error : `HTTP ${res.status}`);
    return json.audioUrl;
  }

  const [contextMenu, setContextMenu] = React.useState<{
    meetingId: string;
    x: number;
    y: number;
  } | null>(null);
  const [folderContextMenu, setFolderContextMenu] = React.useState<{
    folderId: string;
    x: number;
    y: number;
  } | null>(null);

  const [renamingTarget, setRenamingTarget] = React.useState<
    | {
        type: "meeting" | "folder";
        id: string;
      }
    | null
  >(null);
  const [renameDraft, setRenameDraft] = React.useState("");

  const [transcriptEditing, setTranscriptEditing] = React.useState(false);
  const [transcriptDraft, setTranscriptDraft] = React.useState("");

  const [summaryEditing, setSummaryEditing] = React.useState(false);
  const [summaryDraftMinutes, setSummaryDraftMinutes] = React.useState("");
  const [summaryDraftTodos, setSummaryDraftTodos] = React.useState("");
  const [summaryDraftDecisions, setSummaryDraftDecisions] = React.useState("");
  const [courseSummaryDraftKeyPoints, setCourseSummaryDraftKeyPoints] = React.useState("");
  const [summaryEditingKind, setSummaryEditingKind] = React.useState<"meeting" | "course">("meeting");

  const [folders, setFolders] = React.useState<FolderRecord[]>([]);
  const [selectedFolderId, setSelectedFolderId] = React.useState<string | "all" | "unfiled">("all");

  const [newMenu, setNewMenu] = React.useState<{
    x: number;
    y: number;
  } | null>(null);

  const sortedMeetings = React.useMemo(() => {
    const toTime = (iso: string) => {
      const t = new Date(iso).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    return [...meetings].sort((a, b) => {
      const ap = a.pinned ? 1 : 0;
      const bp = b.pinned ? 1 : 0;
      if (ap !== bp) return bp - ap; // pinned first
      return toTime(b.createdAt) - toTime(a.createdAt); // newest first
    });
  }, [meetings]);

  const displayedMeetings = React.useMemo(() => {
    if (selectedFolderId === "all") return sortedMeetings;
    if (selectedFolderId === "unfiled") {
      return sortedMeetings.filter((m) => !m.folderId);
    }
    return sortedMeetings.filter((m) => m.folderId === selectedFolderId);
  }, [sortedMeetings, selectedFolderId]);

  const activeRecordType = active?.recordType === "course" ? "course" : "meeting";
  const contextMeeting = contextMenu
    ? meetings.find((m) => m.id === contextMenu.meetingId) ?? null
    : null;
  const contextFolder = folderContextMenu
    ? folders.find((f) => f.id === folderContextMenu.folderId) ?? null
    : null;

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const items = await fetchMeetingsFromCloud();
        if (cancelled) return;
        setMeetings(items);
        setActiveId(items[0]?.id ?? null);
      } catch (e) {
        if (!cancelled) {
          setErr(e instanceof Error ? e.message : "加载历史记录失败");
        }
      }
    })();
    setFolders(loadFolders());
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    setTranscriptEditing(false);
    setSummaryEditing(false);
    setSummaryEditingKind("meeting");
    setCourseSummaryDraftKeyPoints("");
    setContextMenu(null);
    setFolderContextMenu(null);
    setRenamingTarget(null);
    setNewMenu(null);
  }, [activeId]);

  // #region agent log: menu overlay + positions
  React.useEffect(() => {
    if (!contextMenu && !newMenu) return;
    sendDebugLog({
      hypothesisId: "H1_menu_overlap",
      location: "src/app/page.tsx:menu-overlay-effect",
      message: "Menu state & positions",
      data: {
        hasContextMenu: Boolean(contextMenu),
        contextX: contextMenu?.x ?? null,
        contextY: contextMenu?.y ?? null,
        hasNewMenu: Boolean(newMenu),
        newX: newMenu?.x ?? null,
        newY: newMenu?.y ?? null
      }
    });
  }, [contextMenu, newMenu]);
  // #endregion

  // #region agent log: layout bounds for sidebar/summary
  React.useEffect(() => {
    const asideRect = asideRootRef.current?.getBoundingClientRect();
    const sidebarRect = sidebarInnerRef.current?.getBoundingClientRect();
    const summaryRect = summarySectionRef.current?.getBoundingClientRect();
    sendDebugLog({
      hypothesisId: "H2_layout_bounds",
      location: "src/app/page.tsx:layout-bounds-effect",
      message: "DOM bounds snapshot",
      data: {
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        aside: asideRect
          ? { top: asideRect.top, left: asideRect.left, w: asideRect.width, h: asideRect.height }
          : null,
        sidebar: sidebarRect
          ? { top: sidebarRect.top, left: sidebarRect.left, w: sidebarRect.width, h: sidebarRect.height }
          : null,
        summary: summaryRect
          ? { top: summaryRect.top, left: summaryRect.left, w: summaryRect.width, h: summaryRect.height }
          : null,
        selectedFolderId,
        recState,
        activeRecordType,
        summaryEditing,
        summaryEditingKind,
        transcriptEditing,
        displayedCount: displayedMeetings.length
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeId,
    selectedFolderId,
    recState,
    summaryEditing,
    summaryEditingKind,
    transcriptEditing,
    displayedMeetings.length,
    activeRecordType
  ]);
  // #endregion

  // #region agent log: state coherence on active change
  React.useEffect(() => {
    sendDebugLog({
      hypothesisId: "H4_incorrect_state_branching",
      location: "src/app/page.tsx:active-state-effect",
      message: "Active record type & editor states",
      data: {
        activeId: activeId ?? null,
        activeRecordType,
        hasSummary: Boolean(active?.summary),
        summaryEditing,
        summaryEditingKind,
        recState
      }
    });
  }, [activeId]);
  // #endregion

  // #region agent log: multiple editors visibility
  React.useEffect(() => {
    if (!transcriptEditing && !summaryEditing) return;
    sendDebugLog({
      hypothesisId: "H5_editors_visible",
      location: "src/app/page.tsx:editors-visibility-effect",
      message: "Editors visibility flags",
      data: {
        transcriptEditing,
        summaryEditing,
        summaryEditingKind,
        activeRecordType
      }
    });
  }, [transcriptEditing, summaryEditing, summaryEditingKind, activeRecordType]);
  // #endregion

  React.useEffect(() => {
    if (!contextMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.("[data-meeting-context-menu]")) return;
      setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  React.useEffect(() => {
    if (!folderContextMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.("[data-folder-context-menu]")) return;
      setFolderContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFolderContextMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [folderContextMenu]);

  React.useEffect(() => {
    if (!newMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.("[data-new-menu]")) return;
      setNewMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNewMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [newMenu]);

  function openMeetingContextMenu(e: React.MouseEvent, meetingId: string) {
    e.preventDefault();
    e.stopPropagation();
    setNewMenu(null);
    setFolderContextMenu(null);
    setContextMenu({ meetingId, x: e.clientX, y: e.clientY });
  }

  function openFolderContextMenu(e: React.MouseEvent, folderId: string) {
    e.preventDefault();
    e.stopPropagation();
    setNewMenu(null);
    setContextMenu(null);
    setFolderContextMenu({ folderId, x: e.clientX, y: e.clientY });
  }

  function openNewMenu(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setFolderContextMenu(null);
    setNewMenu({ x: e.clientX, y: e.clientY });
  }

  function startRenameMeeting(meetingId: string) {
    const m = meetings.find((x) => x.id === meetingId);
    if (!m) return;
    setRenamingTarget({ type: "meeting", id: meetingId });
    setRenameDraft(m.title);
    setContextMenu(null);
  }

  function startRenameFolder(folderId: string) {
    const f = folders.find((x) => x.id === folderId);
    if (!f) return;
    setRenamingTarget({ type: "folder", id: folderId });
    setRenameDraft(f.name);
    setFolderContextMenu(null);
  }

  async function saveRename() {
    if (!renamingTarget) return;
    const v = renameDraft.trim();
    if (!v) return;
    if (renamingTarget.type === "meeting") {
      const m = meetings.find((x) => x.id === renamingTarget.id);
      if (!m) return;
      const saved = await saveMeetingToCloud({ ...m, title: v });
      setMeetings((prev) => upsertInState(prev, saved));
    } else {
      const nextFolders = renameFolder(renamingTarget.id, v);
      setFolders(nextFolders);
    }
    setRenamingTarget(null);
    setRenameDraft("");
  }

  async function removeMeeting(meetingId: string) {
    if (!window.confirm("确定删除这条会议记录？此操作不可恢复。")) return;
    await deleteMeetingInCloud(meetingId);
    const next = meetings.filter((m) => m.id !== meetingId);
    setMeetings(next);
    setContextMenu(null);
    if (activeId === meetingId) {
      setActiveId(next[0]?.id ?? null);
    }
    delete lastAudioByMeetingIdRef.current[meetingId];
  }

  function removeFolder(folderId: string) {
    if (!window.confirm("确定删除这个文件夹？文件不会删除，会移动到未归类。")) return;
    const result = deleteFolder(folderId);
    setFolders(result.folders);
    setMeetings(result.meetings);
    if (selectedFolderId === folderId) {
      setSelectedFolderId("unfiled");
    }
    setFolderContextMenu(null);
  }

  async function togglePinned(meetingId: string, pinned: boolean) {
    const current = meetings.find((m) => m.id === meetingId);
    if (!current) return;
    const saved = await saveMeetingToCloud({ ...current, pinned });
    setMeetings((prev) => upsertInState(prev, saved));
  }

  async function moveMeetingToFolderFromMenu(meetingId: string) {
    const opts: Array<{ idx: number; label: string; folderId?: string }> = [
      { idx: 0, label: "未归类", folderId: undefined }
    ];
    for (const f of folders) {
      opts.push({ idx: opts.length, label: f.name, folderId: f.id });
    }

    const text =
      "选择文件夹（输入序号）：\n" +
      opts.map((o) => `${o.idx}. ${o.label}`).join("\n");

    const input = window.prompt(text, "0");
    if (input == null) return;
    const idx = Number(input);
    if (!Number.isFinite(idx) || !Number.isInteger(idx)) return;
    const opt = opts.find((o) => o.idx === idx);
    if (!opt) return;

    const current = meetings.find((m) => m.id === meetingId);
    if (!current) return;
    const saved = await saveMeetingToCloud({ ...current, folderId: opt.folderId });
    setMeetings((prev) => upsertInState(prev, saved));
    setSelectedFolderId(opt.folderId ? opt.folderId : "unfiled");
    setContextMenu(null);
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setErr("复制失败：请检查浏览器剪贴板权限。");
    }
  }

  function exportCurrentAudio() {
    if (!active) return;
    const audio = lastAudioByMeetingIdRef.current[active.id];
    const audioUrl = active.audioUrl;
    if (!audio && !audioUrl) {
      setErr("当前没有可导出的音频：请先录制/上传后再导出。");
      return;
    }

    const ext = audio
      ? audio.type.includes("wav")
        ? "wav"
        : audio.type.includes("mpeg")
          ? "mp3"
          : audio.type.includes("ogg")
            ? "ogg"
            : "webm"
      : "wav";
    const safeTitle = (active.title || "recording").replace(/[\\/:*?\"<>|]/g, "_");
    const filename = `${safeTitle}.${ext}`;

    const url = audio ? URL.createObjectURL(audio) : audioUrl!;
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    if (!audio) a.target = "_blank";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (audio) URL.revokeObjectURL(url);
  }

  function startTranscriptEdit() {
    if (!active) return;
    setTranscriptDraft(active.transcript ?? "");
    setTranscriptEditing(true);
  }

  async function saveTranscriptEdit() {
    if (!active) return;
    const saved = await saveMeetingToCloud({ ...active, transcript: transcriptDraft });
    setMeetings((prev) => upsertInState(prev, saved));
    setTranscriptEditing(false);
  }

  function startSummaryEdit() {
    if (!active?.summary) return;
    const s = active.summary as any;
    if (activeRecordType === "course") {
      setSummaryEditingKind("course");
      setCourseSummaryDraftKeyPoints((Array.isArray(s.keyPoints) ? s.keyPoints : []).join("\n"));
    } else {
      setSummaryEditingKind("meeting");
      setSummaryDraftMinutes(s.minutes ?? "");
      setSummaryDraftTodos((s.todos ?? []).join("\n"));
      setSummaryDraftDecisions((s.decisions ?? []).join("\n"));
    }
    setSummaryEditing(true);
  }

  async function saveSummaryEdit() {
    if (!active) return;

    if (activeRecordType === "course") {
      const keyPoints = linesToBulletList(courseSummaryDraftKeyPoints);
      const nextRec: MeetingRecord = {
        ...active,
        summary: {
          ...(active.summary as any),
          keyPoints: keyPoints.length ? keyPoints : undefined
        }
      };
      const saved = await saveMeetingToCloud(nextRec);
      setMeetings((prev) => upsertInState(prev, saved));
      setSummaryEditing(false);
      return;
    }

    const todos = linesToBulletList(summaryDraftTodos);
    const decisions = linesToBulletList(summaryDraftDecisions);
    const nextRec: MeetingRecord = {
      ...active,
      summary: {
        ...(active.summary as any),
        minutes: summaryDraftMinutes.trim() || undefined,
        todos: todos.length ? todos : undefined,
        decisions: decisions.length ? decisions : undefined
      }
    };
    const saved = await saveMeetingToCloud(nextRec);
    setMeetings((prev) => upsertInState(prev, saved));
    setSummaryEditing(false);
  }

  async function createRecord(recordType: "meeting" | "course", folderId?: string) {
    const now = new Date();
    const prefix = recordType === "course" ? "课程" : "会议";
    const m: MeetingRecord = {
      id: crypto.randomUUID(),
      title: `${prefix} ${now.toLocaleDateString("zh-CN")} ${now.toLocaleTimeString("zh-CN", {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit"
      })}`,
      createdAt: now.toISOString(),
      recordType,
      folderId: folderId || undefined
    };
    const saved = await saveMeetingToCloud(m);
    setMeetings((prev) => upsertInState(prev, saved));
    setActiveId(saved.id);
    return saved;
  }

  async function startRecording() {
    setErr(null);
    const m = active ?? (await createRecord("meeting"));

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    mediaRecorderRef.current = recorder;
    chunksRef.current = [];
    startedAtRef.current = Date.now();

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };

    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const mime = recorder.mimeType || "audio/webm";
      const raw = new Blob(chunksRef.current, { type: mime });
      const audioBlob = await blobToWav(raw);

      const durationMs =
        startedAtRef.current == null ? undefined : Date.now() - startedAtRef.current;

      const updated: MeetingRecord = {
        ...m,
        durationMs,
        audioMime: audioBlob.type || mime,
        audioSize: audioBlob.size
      };
      const audioUrl = await uploadAudioToCloud(updated.id, audioBlob);
      const saved = await saveMeetingToCloud({ ...updated, audioUrl });
      lastAudioByMeetingIdRef.current[saved.id] = audioBlob;
      setMeetings((prev) => upsertInState(prev, saved));
      setActiveId(saved.id);
      setRecState("stopped");

      // skeleton: transcribe automatically once stopped
      await transcribe(saved.id, audioBlob);
    };

    recorder.start();
    setRecState("recording");
  }

  function stopRecording() {
    setErr(null);
    const r = mediaRecorderRef.current;
    if (!r) return;
    if (r.state === "inactive") return;
    r.stop();
  }

  async function transcribe(meetingId: string, audio: Blob) {
    setErr(null);
    setRecState("uploading");
    setSumErr(null);

    const form = new FormData();
    const filename = audio.type.includes("wav") ? "recording.wav" : "recording.webm";
    form.append("file", audio, filename);
    form.append("meetingId", meetingId);

    try {
      setRecState("transcribing");
      const res = await fetch("/api/transcribe", { method: "POST", body: form });
      const json = (await res.json()) as
        | { ok: true; transcript: string }
        | { ok: false; error: string };

      if (!res.ok || !json.ok) {
        throw new Error(!json.ok ? json.error : `HTTP ${res.status}`);
      }

      const current = meetingsRef.current.find((m) => m.id === meetingId) ?? null;
      if (!current) throw new Error("找不到对应的记录（meetingId）");

      const saved = await saveMeetingToCloud({ ...current, transcript: json.transcript });
      setMeetings((prev) => upsertInState(prev, saved));
      setActiveId(saved.id);
      const kind = saved.recordType === "course" ? "course" : "meeting";
      await summarizeRecord(saved.id, kind, json.transcript);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "转写失败");
      setRecState("stopped");
    }
  }

  async function summarizeRecord(
    meetingId: string,
    kind: "meeting" | "course",
    transcript: string
  ) {
    // Avoid blocking UI forever: show summary loading state but keep transcript visible.
    setRecState("summarizing");
    try {
      const res = await fetch("/api/summarize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meetingId, kind, transcript })
      });
      const json = (await res.json()) as
        | { ok: true; summary: MeetingRecord["summary"] }
        | { ok: false; error: string };

      if (!res.ok || !json.ok) {
        throw new Error(!json.ok ? json.error : `HTTP ${res.status}`);
      }

      const current = meetingsRef.current.find((m) => m.id === meetingId) ?? null;
      if (!current) throw new Error("找不到对应的记录（用于写入总结）");

      const saved = await saveMeetingToCloud({
        ...current,
        summary: json.summary ?? undefined
      });
      setMeetings((prev) => upsertInState(prev, saved));
      setActiveId(saved.id);
      setSumErr(null);
    } catch (e) {
      setSumErr(
        e instanceof Error
          ? e.message
          : kind === "course"
            ? "生成课程总结失败"
            : "生成会议总结失败"
      );
    } finally {
      setRecState("stopped");
    }
  }

  async function uploadVoiceFile(file: File) {
    setErr(null);
    if (!file) return;

    const m = active ?? (await createRecord("meeting"));

    try {
      const audioBlob = await blobToWav(file);
      lastAudioByMeetingIdRef.current[m.id] = audioBlob;

      const updated: MeetingRecord = {
        ...m,
        audioMime: audioBlob.type || file.type,
        audioSize: audioBlob.size
      };
      const audioUrl = await uploadAudioToCloud(updated.id, audioBlob);
      const saved = await saveMeetingToCloud({ ...updated, audioUrl });
      setMeetings((prev) => upsertInState(prev, saved));
      setActiveId(saved.id);

      await transcribe(saved.id, audioBlob);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "上传/转码失败");
      setRecState("stopped");
    }
  }

  const statusLabel = (() => {
    switch (recState) {
      case "idle":
        return "准备就绪";
      case "recording":
        return "录音中…";
      case "stopped":
        return "已停止";
      case "uploading":
        return "上传音频…";
      case "transcribing":
        return "讯飞转写中…";
      case "summarizing":
        return activeRecordType === "course" ? "生成课程总结…" : "生成会议纪要…";
      default:
        return "状态未知";
    }
  })();

  return (
    <div className="min-h-dvh bg-white text-zinc-900">
      <div className="mx-auto flex min-h-dvh w-full max-w-[1400px]">
        <aside ref={asideRootRef} className="w-[320px] border-r bg-white">
          <div className="flex h-14 items-center justify-between px-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" />
              <span className="text-sm font-semibold tracking-tight">Potarange</span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={openNewMenu}
              className="h-8"
            >
              新建
            </Button>
          </div>
          <Separator />
          <ScrollArea className="h-[calc(100dvh-56px)]">
            <div ref={sidebarInnerRef} className="p-2">
              <div className="space-y-2">
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId("all")}
                    className={cn(
                      "w-full rounded-lg px-3 py-2 text-left text-sm transition-colors",
                      selectedFolderId === "all"
                        ? "bg-zinc-100 font-medium"
                        : "text-zinc-700 hover:bg-zinc-50"
                    )}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId("unfiled")}
                    className={cn(
                      "w-full rounded-lg px-3 py-2 text-left text-sm transition-colors",
                      selectedFolderId === "unfiled"
                        ? "bg-zinc-100 font-medium"
                        : "text-zinc-700 hover:bg-zinc-50"
                    )}
                  >
                    未归类
                  </button>
                  {folders.length > 0 && (
                    <div className="pt-1">
                      <div className="px-3 text-xs font-medium text-zinc-500">文件夹</div>
                      <div className="mt-1 space-y-1">
                        {folders.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setSelectedFolderId(f.id)}
                            onContextMenu={(e) => openFolderContextMenu(e, f.id)}
                            className={cn(
                              "w-full rounded-lg px-3 py-2 text-left text-sm transition-colors",
                              selectedFolderId === f.id
                                ? "bg-zinc-100 font-medium"
                                : "text-zinc-700 hover:bg-zinc-50"
                            )}
                          >
                            {renamingTarget?.type === "folder" && renamingTarget.id === f.id ? (
                              <input
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void saveRename().catch((err) =>
                                      setErr(err instanceof Error ? err.message : "重命名失败")
                                    );
                                  } else if (e.key === "Escape") {
                                    setRenamingTarget(null);
                                  }
                                }}
                                className="w-full rounded border border-zinc-300 bg-white px-2 py-1 text-sm outline-none"
                              />
                            ) : (
                              f.name
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="my-2 border-t border-zinc-600/40" />

                {displayedMeetings.length === 0 ? (
                  <div className="p-3 text-sm text-zinc-500">
                    当前筛选下暂无记录。点击“新建”或直接开始录音。
                  </div>
                ) : (
                  <div className="space-y-1">
                    {displayedMeetings.map((m) => {
                      const isActive = m.id === activeId;
                      const isPinned = Boolean(m.pinned);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setActiveId(m.id)}
                          onContextMenu={(e) => openMeetingContextMenu(e, m.id)}
                          className={cn(
                            "w-full rounded-lg px-3 py-2 text-left transition-colors",
                            isActive ? "bg-zinc-100" : isPinned ? "bg-zinc-50" : "hover:bg-zinc-50"
                          )}
                        >
                          <div className="truncate text-sm font-medium">
                            {renamingTarget?.type === "meeting" && renamingTarget.id === m.id ? (
                              <input
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void saveRename().catch((err) =>
                                      setErr(err instanceof Error ? err.message : "重命名失败")
                                    );
                                  } else if (e.key === "Escape") {
                                    setRenamingTarget(null);
                                  }
                                }}
                                className="w-full rounded border border-zinc-300 bg-white px-2 py-1 text-sm outline-none"
                              />
                            ) : (
                              m.title
                            )}
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-xs text-zinc-500">
                            <span className="truncate">{formatDateTime(m.createdAt)}</span>
                            {typeof m.audioSize === "number" && (
                              <>
                                <span>·</span>
                                <span className="truncate">{bytes(m.audioSize)}</span>
                              </>
                            )}
                            {m.recordType === "course" && <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[10px]">课程</span>}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </ScrollArea>
          {contextMenu && (
            <div
              data-meeting-context-menu
              className="fixed z-[100] min-w-[148px] rounded-lg border border-zinc-200 bg-white py-1 text-sm shadow-lg"
              style={{
                left: Math.min(contextMenu.x, typeof window !== "undefined" ? window.innerWidth - 168 : contextMenu.x),
                top: Math.min(contextMenu.y, typeof window !== "undefined" ? window.innerHeight - 132 : contextMenu.y)
              }}
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => startRenameMeeting(contextMenu.meetingId)}
              >
                <Pencil className="h-3.5 w-3.5 opacity-70" />
                重命名
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => {
                  void togglePinned(contextMenu.meetingId, !contextMeeting?.pinned).catch((err) =>
                    setErr(err instanceof Error ? err.message : "置顶操作失败")
                  );
                }}
              >
                <Pin className="h-3.5 w-3.5 opacity-70" />
                {contextMeeting?.pinned ? "取消置顶" : "置顶"}
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => {
                  void moveMeetingToFolderFromMenu(contextMenu.meetingId).catch((err) =>
                    setErr(err instanceof Error ? err.message : "移动失败")
                  );
                }}
              >
                <Pin className="h-3.5 w-3.5 opacity-70 rotate-90" />
                移动
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-red-600 hover:bg-red-50"
                onClick={() => {
                  void removeMeeting(contextMenu.meetingId).catch((err) =>
                    setErr(err instanceof Error ? err.message : "删除会议失败")
                  );
                }}
              >
                <Trash2 className="h-3.5 w-3.5 opacity-80" />
                删除
              </button>
            </div>
          )}

          {folderContextMenu && (
            <div
              data-folder-context-menu
              className="fixed z-[100] min-w-[148px] rounded-lg border border-zinc-200 bg-white py-1 text-sm shadow-lg"
              style={{
                left: Math.min(
                  folderContextMenu.x,
                  typeof window !== "undefined" ? window.innerWidth - 168 : folderContextMenu.x
                ),
                top: Math.min(
                  folderContextMenu.y,
                  typeof window !== "undefined" ? window.innerHeight - 102 : folderContextMenu.y
                )
              }}
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => startRenameFolder(folderContextMenu.folderId)}
              >
                <Pencil className="h-3.5 w-3.5 opacity-70" />
                重命名
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-red-600 hover:bg-red-50"
                onClick={() => removeFolder(folderContextMenu.folderId)}
              >
                <Trash2 className="h-3.5 w-3.5 opacity-80" />
                删除
              </button>
            </div>
          )}

          {newMenu && (
            <div
              data-new-menu
              className="fixed z-[101] min-w-[190px] rounded-lg border border-zinc-200 bg-white py-1 text-sm shadow-lg"
              style={{
                left: Math.min(
                  newMenu.x,
                  typeof window !== "undefined" ? window.innerWidth - 200 : newMenu.x
                ),
                top: Math.min(
                  newMenu.y,
                  typeof window !== "undefined" ? window.innerHeight - 160 : newMenu.y
                )
              }}
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => {
                  const folderId =
                    selectedFolderId === "all" || selectedFolderId === "unfiled"
                      ? undefined
                      : selectedFolderId;
                  void createRecord("meeting", folderId).catch((err) =>
                    setErr(err instanceof Error ? err.message : "创建会议失败")
                  );
                  setNewMenu(null);
                }}
              >
                新建会议记录
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => {
                  const folderId =
                    selectedFolderId === "all" || selectedFolderId === "unfiled"
                      ? undefined
                      : selectedFolderId;
                  void createRecord("course", folderId).catch((err) =>
                    setErr(err instanceof Error ? err.message : "创建课程失败")
                  );
                  setNewMenu(null);
                }}
              >
                新建课程记录
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-800 hover:bg-zinc-50"
                onClick={() => {
                  // 新建文件夹：不使用弹窗。先创建一个临时名称的文件夹组件，然后自动进入“就地重命名”。
                  const tempName = "新建文件夹";
                  const nextFolders = createFolder(tempName);
                  setFolders(nextFolders);
                  const folderId = nextFolders[0]?.id;
                  if (folderId) {
                    setSelectedFolderId(folderId);
                    setRenamingTarget({ type: "folder", id: folderId });
                    setRenameDraft(tempName);
                  }
                  setNewMenu(null);
                }}
              >
                新建文件夹
              </button>
            </div>
          )}
        </aside>

        <main className="flex flex-1 flex-col">
          <header className="flex h-14 items-center justify-between border-b px-6">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">
                {active?.title ?? "未选择会议"}
              </div>
              <div className="mt-0.5 text-xs text-zinc-500">{statusLabel}</div>
            </div>
            <div className="flex items-center gap-2">
              {recState !== "recording" ? (
                <>
                  <Button
                    onClick={() => startRecording()}
                    className="gap-2"
                    disabled={recState === "uploading" || recState === "transcribing"}
                  >
                    <Mic className="h-4 w-4" />
                    开始录音
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                    className="gap-2"
                    disabled={recState === "uploading" || recState === "transcribing"}
                  >
                    <Upload className="h-4 w-4" />
                    上传语音
                  </Button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={async (e) => {
                      const inputEl = e.target as HTMLInputElement;
                      const file = inputEl.files?.[0];
                      if (!file) return;
                      await uploadVoiceFile(file);
                      // allow re-select same file
                      if (fileInputRef.current) fileInputRef.current.value = "";
                      else inputEl.value = "";
                    }}
                  />
                </>
              ) : (
                <Button onClick={() => stopRecording()} variant="destructive" className="gap-2">
                  <StopCircle className="h-4 w-4" />
                  停止
                </Button>
              )}
            </div>
          </header>

          <div className="flex flex-1 flex-col gap-6 p-6">
            {err && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {err}
              </div>
            )}

            <section className="rounded-xl border bg-white p-5">
              <div className="flex items-center gap-2">
                <AudioLines className="h-4 w-4 text-zinc-700" />
                <div className="text-sm font-semibold">当前录音</div>
              </div>
              <div className="mt-3 grid gap-3 text-sm text-zinc-600 sm:grid-cols-3">
                <div className="rounded-lg bg-zinc-50 px-3 py-2">
                  <div className="text-xs text-zinc-500">状态</div>
                  <div className="mt-1 font-medium text-zinc-900">{statusLabel}</div>
                </div>
                <div className="rounded-lg bg-zinc-50 px-3 py-2">
                  <div className="text-xs text-zinc-500">音频</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2 font-medium text-zinc-900">
                    <FileAudio className="h-4 w-4 text-zinc-700" />
                    <span className="truncate">
                      {active?.audioMime ?? "未生成"}
                      {active?.audioSize != null ? ` · ${bytes(active.audioSize)}` : ""}
                    </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 shrink-0 gap-1 px-2 text-zinc-600"
                      disabled={!active?.audioSize}
                      onClick={exportCurrentAudio}
                    >
                      <Download className="h-3.5 w-3.5" />
                      导出
                    </Button>
                  </div>
                </div>
                <div className="rounded-lg bg-zinc-50 px-3 py-2">
                  <div className="text-xs text-zinc-500">动作</div>
                  <div className="mt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-2"
                      disabled={!active?.audioSize || recState === "transcribing"}
                      onClick={async () => {
                        if (!active) return;
                        const audio = lastAudioByMeetingIdRef.current[active.id];
                        if (!audio) {
                          setErr("当前页面内存中没有音频数据：请重新录制后再转写。");
                          return;
                        }
                        await transcribe(active.id, audio);
                      }}
                    >
                      {recState === "transcribing" ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Pause className="h-4 w-4" />
                      )}
                      重新转写
                    </Button>
                  </div>
                </div>
              </div>
            </section>

            <section className="rounded-xl border bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-sm font-semibold">转写文本</span>
                  <span className="text-xs text-zinc-500">（讯飞非实时转写）</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 px-2 text-zinc-600"
                    disabled={!active}
                    onClick={() => {
                      if (!active) return;
                      const text = transcriptEditing
                        ? transcriptDraft
                        : active.transcript !== undefined
                          ? active.transcript ||
                            "转写完成，但未解析到文本（请再试一次或把接口返回的原始错误发我）。"
                          : "暂无转写结果。停止录音后会自动请求转写。";
                      void copyText(text);
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    复制
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 px-2 text-zinc-600"
                    disabled={!active}
                    onClick={() => {
                      if (transcriptEditing) {
                        void saveTranscriptEdit().catch((err) =>
                          setErr(err instanceof Error ? err.message : "保存转写失败")
                        );
                      }
                      else startTranscriptEdit();
                    }}
                  >
                    {transcriptEditing ? (
                      <>
                        <Save className="h-3.5 w-3.5" />
                        保存
                      </>
                    ) : (
                      <>
                        <Pencil className="h-3.5 w-3.5" />
                        修改
                      </>
                    )}
                  </Button>
                </div>
              </div>
              {transcriptEditing ? (
                <textarea
                  className="mt-3 min-h-[200px] w-full resize-y rounded-lg border border-zinc-200 bg-white p-4 text-sm leading-6 text-zinc-800 outline-none focus:ring-2 focus:ring-zinc-300"
                  value={transcriptDraft}
                  onChange={(e) => setTranscriptDraft(e.target.value)}
                  autoFocus
                />
              ) : (
                <div className="mt-3 whitespace-pre-wrap rounded-lg bg-zinc-50 p-4 text-sm leading-6 text-zinc-800">
                  {active?.transcript !== undefined ? (
                    active.transcript ? (
                      active.transcript
                    ) : (
                      "转写完成，但未解析到文本（请再试一次或把接口返回的原始错误发我）。"
                    )
                  ) : (
                    "暂无转写结果。停止录音后会自动请求转写。"
                  )}
                </div>
              )}
            </section>

            <section
              ref={summarySectionRef}
              className="rounded-xl border bg-white p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-sm font-semibold">
                    {activeRecordType === "course" ? "课程总结" : "会议总结"}
                  </span>
                  <span className="text-xs text-zinc-500">
                    {activeRecordType === "course" ? "重点内容自动总结" : "（GPT-4 / DeepSeek 等兼容 OpenAI）"}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 px-2 text-zinc-600"
                    disabled={!active}
                    onClick={() => {
                      if (!active) return;

                      if (summaryEditing && summaryEditingKind === "course") {
                        const points = linesToBulletList(courseSummaryDraftKeyPoints);
                        const text = [
                          "【重点内容】",
                          points.length ? points.map((p) => `- ${p}`).join("\n") : "暂无重点内容"
                        ].join("\n");
                        void copyText(text);
                        return;
                      }

                      const text = summaryEditing
                        ? [
                            "【纪要】",
                            summaryDraftMinutes.trim() || "（未生成纪要）",
                            "",
                            "【待办】",
                            summaryDraftTodos.trim()
                              ? summaryDraftTodos
                                  .split(/\r?\n/)
                                  .map((l) => l.trim())
                                  .filter(Boolean)
                                  .map((l) => `- ${l.replace(/^[-*•]\s*/, "")}`)
                                  .join("\n")
                              : "暂无待办",
                            "",
                            "【决策】",
                            summaryDraftDecisions.trim()
                              ? summaryDraftDecisions
                                  .split(/\r?\n/)
                                  .map((l) => l.trim())
                                  .filter(Boolean)
                                  .map((l) => `- ${l.replace(/^[-*•]\s*/, "")}`)
                                  .join("\n")
                              : "暂无决策"
                          ].join("\n")
                        : recordSummaryToPlainText(active);
                      void copyText(text);
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    复制
                  </Button>

                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 px-2 text-zinc-600"
                    disabled={!active?.summary}
                    onClick={() => {
                      if (summaryEditing) {
                        void saveSummaryEdit().catch((err) =>
                          setErr(err instanceof Error ? err.message : "保存总结失败")
                        );
                      }
                      else startSummaryEdit();
                    }}
                  >
                    {summaryEditing ? (
                      <>
                        <Save className="h-3.5 w-3.5" />
                        保存
                      </>
                    ) : (
                      <>
                        <Pencil className="h-3.5 w-3.5" />
                        修改
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <div className="mt-3">
                {sumErr && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                    {sumErr}
                  </div>
                )}

                {active?.summary ? (
                  summaryEditing ? (
                    activeRecordType === "course" && summaryEditingKind === "course" ? (
                      <div className="grid gap-3 text-sm text-zinc-800">
                        <div>
                          <div className="text-xs font-medium text-zinc-500">重点内容（每行一条）</div>
                          <textarea
                            className="mt-1 min-h-[160px] w-full resize-y rounded-lg border border-zinc-200 bg-white p-3 leading-6 outline-none focus:ring-2 focus:ring-zinc-300"
                            value={courseSummaryDraftKeyPoints}
                            onChange={(e) => setCourseSummaryDraftKeyPoints(e.target.value)}
                            placeholder="每行一条重点内容"
                            autoFocus
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid gap-3 text-sm text-zinc-800">
                        <div>
                          <div className="text-xs font-medium text-zinc-500">纪要</div>
                          <textarea
                            className="mt-1 min-h-[120px] w-full resize-y rounded-lg border border-zinc-200 bg-white p-3 leading-6 text-zinc-900 outline-none focus:ring-2 focus:ring-zinc-300"
                            value={summaryDraftMinutes}
                            onChange={(e) => setSummaryDraftMinutes(e.target.value)}
                          />
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <div className="text-xs font-medium text-zinc-500">待办（每行一条）</div>
                            <textarea
                              className="mt-1 min-h-[140px] w-full resize-y rounded-lg border border-zinc-200 bg-white p-3 leading-6 outline-none focus:ring-2 focus:ring-zinc-300"
                              value={summaryDraftTodos}
                              onChange={(e) => setSummaryDraftTodos(e.target.value)}
                              placeholder="每行一条待办"
                            />
                          </div>
                          <div>
                            <div className="text-xs font-medium text-zinc-500">决策（每行一条）</div>
                            <textarea
                              className="mt-1 min-h-[140px] w-full resize-y rounded-lg border border-zinc-200 bg-white p-3 leading-6 outline-none focus:ring-2 focus:ring-zinc-300"
                              value={summaryDraftDecisions}
                              onChange={(e) => setSummaryDraftDecisions(e.target.value)}
                              placeholder="每行一条决策"
                            />
                          </div>
                        </div>
                      </div>
                    )
                  ) : activeRecordType === "course" ? (
                    <div className="grid gap-3 text-sm text-zinc-800">
                      <div>
                        <div className="text-xs font-medium text-zinc-500">重点内容</div>
                        <div className="mt-1 rounded-lg bg-zinc-50 p-3">
                          {(active.summary as any).keyPoints?.length ? (
                            <ul className="space-y-1">
                              {((active.summary as any).keyPoints as string[]).map((p, i) => (
                                <li key={i} className="leading-6">
                                  - {p}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <div className="text-zinc-500">暂无重点内容</div>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="grid gap-3 text-sm text-zinc-800">
                      <div>
                        <div className="text-xs font-medium text-zinc-500">纪要</div>
                        <div className="mt-1 whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 leading-6 text-zinc-900">
                          {(active.summary as any).minutes || "（未生成纪要）"}
                        </div>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <div className="text-xs font-medium text-zinc-500">待办</div>
                          <div className="mt-1 rounded-lg bg-zinc-50 p-3">
                            {((active.summary as any).todos as string[] | undefined)?.length ? (
                              <ul className="space-y-1">
                                {((active.summary as any).todos as string[]).map((t, i) => (
                                  <li key={i} className="leading-6">
                                    - {t}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-zinc-500">暂无待办</div>
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-xs font-medium text-zinc-500">决策</div>
                          <div className="mt-1 rounded-lg bg-zinc-50 p-3">
                            {((active.summary as any).decisions as string[] | undefined)?.length ? (
                              <ul className="space-y-1">
                                {((active.summary as any).decisions as string[]).map((d, i) => (
                                  <li key={i} className="leading-6">
                                    - {d}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-zinc-500">暂无决策</div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                ) : (
                  <div className="rounded-lg bg-zinc-50 p-4 text-sm text-zinc-600">
                    {recState === "summarizing"
                      ? activeRecordType === "course"
                        ? "正在生成课程总结…"
                        : "正在生成会议总结…"
                      : activeRecordType === "course"
                        ? "转写完成后会自动生成“重点内容总结”。"
                        : "转写完成后会自动生成“纪要 / 待办 / 决策”。"}
                  </div>
                )}
              </div>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}

function encodeWavPcm16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // AudioFormat=1 (PCM)
  view.setUint16(22, 1, true); // NumChannels=1
  view.setUint32(24, sampleRate, true); // SampleRate
  view.setUint32(28, sampleRate * 2, true); // ByteRate = SampleRate * NumChannels * BitsPerSample/8
  view.setUint16(32, 2, true); // BlockAlign = NumChannels * BitsPerSample/8
  view.setUint16(34, 16, true); // BitsPerSample
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    let s = Math.max(-1, Math.min(1, samples[i]));
    // PCM16
    const int16 = s < 0 ? s * 0x8000 : s * 0x7fff;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return buffer;
}

