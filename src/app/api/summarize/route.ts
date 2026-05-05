export const runtime = "nodejs";

function requiredEnv(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function extractJsonObject(text: string): any | null {
  // Try to be resilient to models that wrap JSON in prose.
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  const slice = text.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const transcript: string | undefined = body?.transcript;
    const kind: "meeting" | "course" = body?.kind === "course" ? "course" : "meeting";

    if (!transcript || typeof transcript !== "string") {
      return Response.json(
        { ok: false as const, error: "Missing transcript" },
        { status: 400 }
      );
    }

    const OPENAI_BASE_URL = requiredEnv("OPENAI_BASE_URL").replace(/\/+$/, "");
    const OPENAI_API_KEY = requiredEnv("OPENAI_API_KEY");
    const OPENAI_MODEL = process.env.OPENAI_MODEL || requiredEnv("OPENAI_MODEL");

    // Context guardrail: transcript can be large.
    const maxChars = 12000;
    const trimmed =
      transcript.length > maxChars ? transcript.slice(0, maxChars) : transcript;

    let system = "";
    let user = "";

    if (kind === "course") {
      system = `你是一个课程重点内容总结助手。请把用户提供的中文课程转写文本，生成结构化课程重点内容总结。
要求：只输出严格 JSON，不要输出任何多余文本。JSON schema：
{
  "keyPoints": string[],
  "raw": string
}`;
      user = `课程转写文本（可能有误差，请尽量基于上下文提炼重点）：
"""
${trimmed}
"""`;
    } else {
      system = `你是一个会议纪要助手。请把用户提供的中文会议转写文本，生成结构化会议结果。
要求：只输出严格 JSON，不要输出任何多余文本。JSON schema：
{
  "minutes": string,
  "todos": string[],
  "decisions": string[],
  "raw": string
}`;
      user = `会议转写文本（可能有误差，请尽量基于上下文总结）：
"""
${trimmed}
"""`;
    }

    const res = await fetch(`${OPENAI_BASE_URL}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user }
        ],
        // Best-effort. Some OpenAI-compatible gateways support it.
        response_format: { type: "json_object" }
      })
    });

    const text = await res.text();
    if (!res.ok) {
      return Response.json(
        { ok: false as const, error: `LLM HTTP ${res.status}: ${text.slice(0, 400)}` },
        { status: 502 }
      );
    }

    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }

    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      return Response.json(
        { ok: false as const, error: "LLM response missing message.content" },
        { status: 502 }
      );
    }

    const parsed = extractJsonObject(content);
    if (!parsed) {
      return Response.json(
        { ok: false as const, error: "LLM did not return valid JSON" },
        { status: 502 }
      );
    }

    if (kind === "course") {
      const summary = {
        keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.map(String) : [],
        raw: typeof parsed.raw === "string" ? parsed.raw : content
      };
      return Response.json({ ok: true as const, summary }, { status: 200 });
    } else {
      const summary = {
        minutes: typeof parsed.minutes === "string" ? parsed.minutes : "",
        todos: Array.isArray(parsed.todos) ? parsed.todos.map(String) : [],
        decisions: Array.isArray(parsed.decisions) ? parsed.decisions.map(String) : [],
        raw: typeof parsed.raw === "string" ? parsed.raw : content
      };
      return Response.json({ ok: true as const, summary }, { status: 200 });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    return Response.json({ ok: false as const, error: msg }, { status: 500 });
  }
}

