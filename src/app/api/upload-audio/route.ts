import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * /api/upload-audio
 *
 * 说明（给新手）：
 * - 浏览器把音频文件 POST 到这里（FormData: file + meetingId）
 * - 服务端把音频上传到 OSS
 * - 返回 audioUrl，并回写到数据库 meetings.audio_url
 *
 * 注意：这里不做跨域处理，因为前端与 Next API 同域调用。
 * 真正需要在阿里云后台配置的是 OSS Bucket 的 CORS（用于浏览器 GET 音频 URL 时不被拦截）。
 */

function extFromMime(mime: string) {
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp4") || mime.includes("m4a")) return "m4a";
  return "webm";
}

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const file = form.get("file");
    const meetingId = String(form.get("meetingId") ?? "");
    if (!(file instanceof File) || !meetingId) {
      return Response.json(
        { ok: false as const, error: "Missing file or meetingId" },
        { status: 400 }
      );
    }

    const ext = extFromMime(file.type || "");
    const objectKey = `${meetingId}/${Date.now()}.${ext}`;

    const supabase = createSupabaseServerClient();
    const bucket = "meeting-recordings";

    // 直接上传到 Supabase Storage（bucket 需要事先创建，并配置为“公开可读”或使用 signed URL）
    // 由于 Next 的 route handler 在 Node 环境下，file 可能不是浏览器标准 File 对象，所以这里转换成 Buffer。
    const buf = Buffer.from(await file.arrayBuffer());
    const { error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(objectKey, buf, {
        contentType: file.type || "application/octet-stream",
        upsert: false
      });

    if (uploadError) throw uploadError;

    const { data: publicData } = supabase.storage
      .from(bucket)
      .getPublicUrl(objectKey);

    const audioUrl = publicData?.publicUrl;
    if (!audioUrl) throw new Error("Failed to build public audioUrl.");

    // 回写数据库：更新 meetings.audio_url
    const { error: updateError } = await supabase
      .from("meetings")
      .update({ audio_url: audioUrl })
      .eq("id", meetingId);
    if (updateError) throw updateError;

    return Response.json({ ok: true as const, audioUrl }, { status: 200 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    console.error("[api/upload-audio POST] %s", msg);
    return Response.json({ ok: false as const, error: msg }, { status: 500 });
  }
}

