import { createClient } from "@supabase/supabase-js";

/**
 * Supabase 服务端客户端（仅在 Next.js Route Handler / Server Component 中使用）。
 *
 * 为了避免前端暴露密钥，服务端优先使用：
 * - `SUPABASE_SERVICE_ROLE_KEY`（推荐：用于写入/Storage 回写）
 *
 * 如果你还没配置 service role key，则会回退到：
 * - `NEXT_PUBLIC_SUPABASE_ANON_KEY`（前提：你的表/Storage 已配置好 RLS 策略允许写入）
 */

declare global {
  // eslint-disable-next-line no-var
  // 用 `any` 避免 SupabaseClient 泛型随版本/环境变化带来的类型不兼容。
  var __potarange_supabase_client: any | undefined;
}

function trimEnv(v: string | undefined) {
  return (v ?? "").trim();
}

export function createSupabaseServerClient() {
  if (global.__potarange_supabase_client) return global.__potarange_supabase_client;

  const supabaseUrl = trimEnv(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey = trimEnv(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const serviceRoleKey = trimEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);

  if (!supabaseUrl) {
    throw new Error(
      "Missing env: NEXT_PUBLIC_SUPABASE_URL. Please set it in .env.local, then restart dev server."
    );
  }

  const key = serviceRoleKey || anonKey;
  if (!key) {
    throw new Error(
      "Missing env: SUPABASE_SERVICE_ROLE_KEY (recommended) or NEXT_PUBLIC_SUPABASE_ANON_KEY. Please set them in .env.local, then restart dev server."
    );
  }

  const client = createClient(supabaseUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  global.__potarange_supabase_client = client;
  return client;
}

