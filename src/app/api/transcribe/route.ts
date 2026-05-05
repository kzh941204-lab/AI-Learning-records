import crypto from "node:crypto";

export const runtime = "nodejs";

function requiredEnv(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function parseWav(buffer: Buffer) {
  // Minimal WAV parser:
  // - iterate RIFF chunks
  // - read fmt chunk for sampleRate/bitsPerSample/channels
  // - read data chunk for raw PCM bytes
  if (buffer.toString("ascii", 0, 4) !== "RIFF") return null;
  if (buffer.toString("ascii", 8, 12) !== "WAVE") return null;

  let offset = 12;
  let sampleRate: number | null = null;
  let channels: number | null = null;
  let bitsPerSample: number | null = null;
  let pcmData: Buffer | null = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;

    if (chunkEnd > buffer.length) break;

    if (chunkId === "fmt ") {
      if (chunkSize < 16) break;
      const audioFormat = buffer.readUInt16LE(chunkStart + 0);
      channels = buffer.readUInt16LE(chunkStart + 2);
      sampleRate = buffer.readUInt32LE(chunkStart + 4);
      bitsPerSample = buffer.readUInt16LE(chunkStart + 14);

      // PCM (1). If not PCM, bail.
      if (audioFormat !== 1) break;
    } else if (chunkId === "data") {
      pcmData = buffer.subarray(chunkStart, chunkEnd);
    }

    offset = chunkEnd + (chunkSize % 2); // pad to even boundary
  }

  if (
    sampleRate == null ||
    channels == null ||
    bitsPerSample == null ||
    pcmData == null
  ) {
    return null;
  }

  return { sampleRate, channels, bitsPerSample, pcmData };
}

function formatDateTimeWithOffset(date = new Date()) {
  // yyyy-MM-dd'T'HH:mm:ss±HHmm (e.g. 2025-09-08T22:58:29+0800)
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const yyyy = date.getFullYear();
  const MM = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const HH = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());

  const tzMinutes = -date.getTimezoneOffset(); // offset east of UTC is positive
  const sign = tzMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(tzMinutes);
  const offH = pad2(Math.floor(abs / 60));
  const offM = pad2(abs % 60);
  return `${yyyy}-${MM}-${dd}T${HH}:${mm}:${ss}${sign}${offH}${offM}`;
}

function randomSignatureRandom() {
  // 16位大小写字母+数字：hex(0-9a-f) 也满足“数字+字母”要求
  return crypto.randomBytes(8).toString("hex");
}

function urlEncodeForSignature(v: string) {
  // Mimic Java URLEncoder behavior closer:
  // - encodeURIComponent encodes spaces as %20; URLEncoder uses '+'
  return encodeURIComponent(v).replace(/%20/g, "+");
}

function computeHmacSha1Base64(secret: string, message: string) {
  return crypto.createHmac("sha1", secret).update(message).digest("base64");
}

function buildSortedBaseString(params: Record<string, string>) {
  const entries = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && String(v).length > 0)
    .sort(([a], [b]) => a.localeCompare(b));

  return entries
    .map(([k, v]) => `${k}=${urlEncodeForSignature(String(v))}`)
    .join("&");
}

function collectWordsFromParsedIat(json: any): string {
  const words: string[] = [];
  if (!json || typeof json !== "object") return "";

  const st = json?.st ?? json;
  const rt = st?.rt;

  const collectFromWs = (wsNode: any) => {
    if (!wsNode) return;
    const wsArr = Array.isArray(wsNode) ? wsNode : wsNode?.ws ? wsNode.ws : null;
    const normalizedWs = Array.isArray(wsArr)
      ? wsArr
      : Array.isArray(wsNode?.ws)
        ? wsNode.ws
        : null;
    const list = normalizedWs ?? (Array.isArray(wsNode) ? wsNode : null);
    if (!list) return;

    for (const wsItem of list) {
      const cw = wsItem?.cw;
      if (!cw) continue;
      if (Array.isArray(cw)) {
        for (const cwItem of cw) {
          const w = cwItem?.w;
          if (typeof w === "string" && w.length > 0) words.push(w);
        }
      } else if (typeof cw?.w === "string" && cw.w.length > 0) {
        words.push(cw.w);
      }
    }
  };

  if (Array.isArray(rt)) {
    for (const rtItem of rt) collectFromWs(rtItem?.ws);
  } else {
    // rt might be an object: { ws: [...] } or contain ws
    collectFromWs(rt?.ws ?? rt);
  }

  // Some payloads may also place ws under st directly
  if (words.length === 0) {
    collectFromWs(st?.ws);
  }

  return words.join("").trim();
}

function extractWFromLfasrOrderResult(orderResult: unknown): string {
  let obj: any = orderResult;
  if (typeof orderResult === "string") {
    try {
      obj = JSON.parse(orderResult);
    } catch {
      return "";
    }
  }
  if (!obj || typeof obj !== "object") return "";

  const lattice = Array.isArray(obj.lattice) ? obj.lattice : Array.isArray(obj.lattice2) ? obj.lattice2 : null;
  if (!lattice) return "";

  let out = "";
  for (const item of lattice) {
    const json1best = item?.json_1best ?? item?.json_1Best ?? item?.json_1Best;
    if (!json1best) continue;

    let parsed: any = json1best;
    if (typeof json1best === "string") {
      try {
        parsed = JSON.parse(json1best);
      } catch {
        // if single segment can't parse, skip it
        continue;
      }
    }

    const segmentText = collectWordsFromParsedIat(parsed);
    if (segmentText) out += segmentText;
  }

  return out.trim();
}

export async function POST(req: Request) {
  try {
    const APPID = requiredEnv("XFYUN_APPID");
    const API_KEY = requiredEnv("XFYUN_API_KEY");
    const API_SECRET = requiredEnv("XFYUN_API_SECRET");
    const TRANSCRIBE_URL = requiredEnv("XFYUN_TRANSCRIBE_URL");

    const base = TRANSCRIBE_URL.replace(/\/+$/, "");
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return Response.json(
        { ok: false as const, error: "Missing audio file (form field: file)" },
        { status: 400 }
      );
    }

    const audioBuf = Buffer.from(await file.arrayBuffer());
    const asWav = parseWav(audioBuf);
    if (!asWav) {
      return Response.json(
        {
          ok: false as const,
          error: "当前仅支持 WAV/PCM16（前端会尽量转成 WAV；若仍失败请上传 wav）"
        },
        { status: 400 }
      );
    }

    const { sampleRate, channels, bitsPerSample, pcmData } = asWav;
    if (sampleRate !== 16000 || channels !== 1 || bitsPerSample !== 16) {
      return Response.json(
        {
          ok: false as const,
          error: `WAV 参数不匹配：sampleRate=${sampleRate}, channels=${channels}, bitsPerSample=${bitsPerSample}（需要 16000/1/16）`
        },
        { status: 400 }
      );
    }

    // Need duration for upload query params (unit: ms)
    const bytesPerSample = bitsPerSample / 8;
    const sampleCount = Math.floor(pcmData.length / bytesPerSample);
    const durationMs = Math.max(1, Math.round((sampleCount / sampleRate) * 1000));

    const signatureRandom = randomSignatureRandom();
    const uploadDateTime = formatDateTimeWithOffset(new Date());

    // Upload: POST /v2/upload
    const fileName = file.name || "recording.wav";
    const fileSize = String(audioBuf.length);
    const duration = String(durationMs);

    const uploadParams: Record<string, string> = {
      appId: APPID,
      accessKeyId: API_KEY,
      dateTime: uploadDateTime,
      signatureRandom,
      fileSize,
      fileName,
      duration,
      language: "autodialect"
    };

    const uploadBaseString = buildSortedBaseString(uploadParams);
    const signature = computeHmacSha1Base64(API_SECRET, uploadBaseString);

    const uploadUrl =
      `${base}/v2/upload?` +
      Object.entries(uploadParams)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("&");

    const uploadRes = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        signature
      },
      body: audioBuf
    });

    const uploadText = await uploadRes.text();
    let uploadJson: any = null;
    try {
      uploadJson = JSON.parse(uploadText);
    } catch {
      // ignore
    }

    if (!uploadRes.ok) {
      return Response.json(
        { ok: false as const, error: `XFyun upload HTTP ${uploadRes.status}: ${uploadText.slice(0, 400)}` },
        { status: 502 }
      );
    }

    if (uploadJson?.code !== "000000") {
      return Response.json(
        {
          ok: false as const,
          error: `XFyun upload failed: ${uploadJson?.descInfo ?? uploadText.slice(0, 400)}`
        },
        { status: 502 }
      );
    }

    const orderId = uploadJson?.content?.orderId;
    if (!orderId) {
      return Response.json(
        { ok: false as const, error: `XFyun upload missing orderId: ${uploadText.slice(0, 400)}` },
        { status: 502 }
      );
    }

    // Poll: POST /v2/getResult (supports polling)
    const resultType = "transfer";
    // taskEstimateTime in docs/examples often ~20-30s, so allow longer.
    const maxAttempts = 30;
    const sleepMs = 2500;

    let lastRespText = "";
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const queryDateTime = formatDateTimeWithOffset(new Date());
      const getParams: Record<string, string> = {
        accessKeyId: API_KEY,
        dateTime: queryDateTime,
        signatureRandom,
        orderId: String(orderId),
        resultType
      };

      const getBaseString = buildSortedBaseString(getParams);
      const getSignature = computeHmacSha1Base64(API_SECRET, getBaseString);

      const getUrl =
        `${base}/v2/getResult?` +
        Object.entries(getParams)
          .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
          .join("&");

      const getRes = await fetch(getUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          signature: getSignature
        },
        body: JSON.stringify({})
      });

      const getText = await getRes.text();
      lastRespText = getText;

      let getJson: any = null;
      try {
        getJson = JSON.parse(getText);
      } catch {
        // ignore
      }

      if (!getRes.ok) continue;

      const statusRaw = getJson?.content?.orderInfo?.status;
      const status =
        typeof statusRaw === "string" ? Number(statusRaw) : statusRaw;

      if (status === 4) {
        const orderResult = getJson?.content?.orderResult;
        const transcript = extractWFromLfasrOrderResult(orderResult);
        return Response.json(
          { ok: true as const, transcript },
          { status: 200 }
        );
      }
      if (status === -1) {
        return Response.json(
          { ok: false as const, error: `XFyun getResult failed: ${getText.slice(0, 400)}` },
          { status: 502 }
        );
      }

      // processing (status 3) or other: wait and retry
      await new Promise((r) => setTimeout(r, sleepMs));
    }

    return Response.json(
      {
        ok: false as const,
        error: `XFyun getResult timeout (still not ready), last response: ${lastRespText.slice(0, 400)}`
      },
      { status: 504 }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    return Response.json({ ok: false as const, error: msg }, { status: 500 });
  }
}

