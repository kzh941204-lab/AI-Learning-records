# Potarange

会议助手：前端录音 → 讯飞转写 → 大模型总结（纪要 / 待办 / 决策）。

## 你需要准备的 API 凭证

### 讯飞开放平台（语音转写）
- **APPID**：`XFYUN_APPID`
- **APIKey**：`XFYUN_API_KEY`
- **APISecret**：`XFYUN_API_SECRET`
- **转写接口 URL**：`XFYUN_TRANSCRIBE_URL`（按你在讯飞控制台开通的具体“非实时转写”HTTP 接口填写）

### 大模型（OpenAI 兼容）
- **Base URL**：`OPENAI_BASE_URL`（如 DeepSeek / 自建网关等）
- **API Key**：`OPENAI_API_KEY`
- **Model**：`OPENAI_MODEL`

## 本地启动

1) 安装 Node.js（建议 20 LTS 或更高）。

2) 安装依赖并启动：

```bash
npm install
npm run dev
```

3) 复制环境变量文件：
- 将 `.env.example` 复制为 `.env.local`，并填入你的凭证。

