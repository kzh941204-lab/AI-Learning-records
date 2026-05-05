export type MeetingSummary = {
  minutes?: string;
  todos?: string[];
  decisions?: string[];
  raw?: string;
};

export type CourseSummary = {
  /** 重点内容总结：通常是多条 bullet。 */
  keyPoints?: string[];
  raw?: string;
};

export type MeetingRecord = {
  id: string;
  title: string;
  createdAt: string;
  audioUrl?: string;
  /** 会议记录 / 课程记录 */
  recordType?: "meeting" | "course";

  /** 置顶（仅影响左侧列表展示顺序与高亮） */
  pinned?: boolean;

  /** 归属文件夹；未归类则为空 */
  folderId?: string;

  durationMs?: number;
  audioMime?: string;
  audioSize?: number;
  transcript?: string;
  summary?: MeetingSummary | CourseSummary;
};

export type FolderRecord = {
  id: string;
  name: string;
  createdAt: string;
};

const KEY = "luyu_ai.meetings.v1";
const FOLDER_KEY = "luyu_ai.folders.v1";

function safeParse<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function loadMeetings(): MeetingRecord[] {
  if (typeof window === "undefined") return [];
  const parsed = safeParse<MeetingRecord[]>(window.localStorage.getItem(KEY));
  const items = Array.isArray(parsed) ? parsed : [];
  // Backward compatibility for older localStorage payloads.
  return items.map((m) => ({
    ...m,
    recordType: m.recordType === "course" ? "course" : "meeting",
    pinned: Boolean(m.pinned),
    folderId: m.folderId ?? undefined
  }));
}

export function saveMeetings(items: MeetingRecord[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(KEY, JSON.stringify(items));
}

export function upsertMeeting(next: MeetingRecord) {
  const items = loadMeetings();
  const idx = items.findIndex((m) => m.id === next.id);
  if (idx >= 0) items[idx] = next;
  else items.unshift(next);
  saveMeetings(items);
  return items;
}

export function deleteMeeting(id: string) {
  const items = loadMeetings().filter((m) => m.id !== id);
  saveMeetings(items);
  return items;
}

export function setMeetingPinned(id: string, pinned: boolean) {
  const items = loadMeetings();
  const next = items.map((m) => (m.id === id ? { ...m, pinned } : m));
  saveMeetings(next);
  return next;
}

/** Backward compatible name. */
export function pinMeetingToTop(id: string) {
  return setMeetingPinned(id, true);
}

export function moveMeetingToFolder(id: string, folderId?: string) {
  const items = loadMeetings();
  const next = items.map((m) => (m.id === id ? { ...m, folderId: folderId || undefined } : m));
  saveMeetings(next);
  return next;
}

export function loadFolders(): FolderRecord[] {
  if (typeof window === "undefined") return [];
  const parsed = safeParse<FolderRecord[]>(window.localStorage.getItem(FOLDER_KEY));
  return Array.isArray(parsed) ? parsed : [];
}

export function createFolder(name: string) {
  const n = name.trim();
  if (!n) return loadFolders();
  const items = loadFolders();
  const folder: FolderRecord = {
    id: crypto.randomUUID(),
    name: n,
    createdAt: new Date().toISOString()
  };
  const next = [folder, ...items];
  window.localStorage.setItem(FOLDER_KEY, JSON.stringify(next));
  return next;
}

export function renameFolder(id: string, name: string) {
  const n = name.trim();
  if (!n) return loadFolders();
  const items = loadFolders();
  const next = items.map((f) => (f.id === id ? { ...f, name: n } : f));
  window.localStorage.setItem(FOLDER_KEY, JSON.stringify(next));
  return next;
}

export function deleteFolder(id: string) {
  const nextFolders = loadFolders().filter((f) => f.id !== id);
  window.localStorage.setItem(FOLDER_KEY, JSON.stringify(nextFolders));
  const nextMeetings = loadMeetings().map((m) =>
    m.folderId === id ? { ...m, folderId: undefined } : m
  );
  saveMeetings(nextMeetings);
  return { folders: nextFolders, meetings: nextMeetings };
}


