import { NextResponse } from "next/server";
import type { MeetingRecord } from "@/lib/storage";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function mapDbRowToMeetingRecord(row: any): MeetingRecord {
  return {
    id: String(row.id),
    title: String(row.title ?? ""),
    transcript: row.transcript ?? undefined,
    summary: row.summary ?? undefined,
    audioUrl: row.audio_url ?? undefined,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    recordType: (row.record_type ?? "meeting") as MeetingRecord["recordType"],
    pinned: Boolean(row.pinned),
    folderId: row.folder_id ?? undefined,
    durationMs: row.duration_ms ?? undefined,
    audioMime: row.audio_mime ?? undefined,
    audioSize: row.audio_size ?? undefined
  };
}

function mapMeetingRecordToDbRow(m: MeetingRecord) {
  return {
    id: m.id,
    title: m.title,
    transcript: m.transcript ?? null,
    summary: m.summary ?? null,
    audio_url: m.audioUrl ?? null,
    created_at: m.createdAt ?? new Date().toISOString(),
    record_type: m.recordType ?? "meeting",
    pinned: Boolean(m.pinned),
    folder_id: m.folderId ?? null,
    duration_ms: m.durationMs ?? null,
    audio_mime: m.audioMime ?? null,
    audio_size: m.audioSize ?? null
  };
}

// 获取会议列表 (GET)
export async function GET() {
  try {
    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase
      .from("meetings")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;

    const meetings = (data ?? []).map(mapDbRowToMeetingRecord);
    return NextResponse.json({ ok: true, meetings });
  } catch (err: any) {
    console.error("Supabase GET /api/meetings Error:", err);
    return NextResponse.json(
      { ok: false, error: err?.message ?? String(err) },
      { status: 500 }
    );
  }
}

// 保存会议 (POST)
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const meeting = body?.meeting as MeetingRecord | undefined;
    if (!meeting?.id || !meeting?.title) {
      return NextResponse.json(
        { ok: false, error: "Missing meeting.id or meeting.title" },
        { status: 400 }
      );
    }

    const supabase = createSupabaseServerClient();
    const payload = mapMeetingRecordToDbRow(meeting);

    // upsert 以 id 为冲突键
    const { error } = await supabase
      .from("meetings")
      .upsert(payload, { onConflict: "id" });

    if (error) throw error;

    return NextResponse.json({ ok: true, meeting });
  } catch (err: any) {
    console.error("Supabase POST /api/meetings Error:", err);
    return NextResponse.json(
      { ok: false, error: err?.message ?? String(err) },
      { status: 500 }
    );
  }
}

// 删除会议 (DELETE) - 前端调用：/api/meetings?id=xxx
export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (!id) {
      return NextResponse.json(
        { ok: false, error: "Missing id query param" },
        { status: 400 }
      );
    }

    const supabase = createSupabaseServerClient();
    const { error } = await supabase.from("meetings").delete().eq("id", id);
    if (error) throw error;

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error("Supabase DELETE /api/meetings Error:", err);
    return NextResponse.json(
      { ok: false, error: err?.message ?? String(err) },
      { status: 500 }
    );
  }
}
