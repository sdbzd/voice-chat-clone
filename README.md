# 🎤 语音克隆对话 — Voice Chat Clone

网页语音对话 + 声音克隆。对着麦克风说话，AI 用你的克隆音色回答。

## 架构

```
浏览器 ──→ Cloudflare Worker ──→ Groq (Whisper ASR + LLM)
          → Fish Audio (声音克隆 + TTS)
```

### 服务依赖

| 服务 | 用途 | 免费额度 |
|------|------|----------|
| [Groq](https://groq.com) | 语音识别 (Whisper) + LLM 对话 | 1h 音频/天 + 30 req/min |
| [Fish Audio](https://fish.audio) | 声音克隆 + 文本转语音 | 100 分钟/月 |
| [Cloudflare Workers](https://workers.cloudflare.com) | API 后端 | 10 万请求/天 |

## 部署准备

### 1. 获取 API Key

**Groq** (免费):
1. 访问 [console.groq.com/keys](https://console.groq.com/keys)
2. 创建 API Key
3. 保存为 `GROQ_API_KEY`

**Fish Audio** (免费):
1. 访问 [fish.audio](https://fish.audio) → 注册 → Developer
2. 创建 API Key
3. 保存为 `FISH_API_KEY`

### 2. 配置 Cloudflare Secrets

```bash
# 安装 wrangler
npm install -g wrangler

# 登录
wrangler login

# 注入 secrets
cd worker
echo "gsk_your_groq_key" | wrangler secret put GROQ_API_KEY
echo "your_fish_key" | wrangler secret put FISH_API_KEY
```

### 3. 部署

```bash
# 部署 Worker
cd worker
wrangler deploy

# 部署前端到 Pages
wrangler pages deploy ../frontend --project-name=voice-chat-clone
```

### 4. GitHub Actions (CI/CD)

在 GitHub 仓库的 Settings → Secrets and variables → Actions 中添加：

| Secret | 说明 |
|--------|------|
| `CF_API_TOKEN` | Cloudflare API Token (权限: Workers + Pages) |
| `GROQ_API_KEY` | Groq API Key |
| `FISH_API_KEY` | Fish Audio API Key |

当前仅提供检查工作流；部署需手动执行。

## 使用

1. 部署前设置 `wrangler secret put APP_ACCESS_TOKEN`（随机长令牌）；前端设置面板输入同一令牌。
2. 默认允许 `https://voice-chat-clone.pages.dev`；其他域名请设置 `ALLOWED_ORIGINS`，逗号分隔。
3. 点击麦克风开始、再次点击结束；支持文本输入、停止播放、清空记录。
4. 音色克隆仅在明确授权并上传样本后执行，私有音色 ID 保存在浏览器。
5. 可在 Cloudflare Dashboard 配置名为 `VOICE_LIMITER` 的限流绑定（建议每 IP 60 次/分钟）；未绑定时不提供分布式限流。

## 测试

Node 22: `node --experimental-default-type=module --test worker/test/worker.test.mjs`。

语音模型、真实音频延迟和移动设备自动播放仍需线上验证。生产部署不由测试工作流自动触发。

## 流式对话

支持 SSE 增量文本、分句合成与顺序播放，自动断句采用浏览器能量检测（非神经网络 VAD）；连续对话可在设置中启用。停止按钮退出连续模式。实际延迟以设备与上游服务为准。

## 自动部署

在 GitHub Actions Secrets 配置 CF_API_TOKEN、CF_ACCOUNT_ID、APP_ACCESS_TOKEN；保留 Worker 原有上游 Secrets。master 更新后执行测试、Worker 部署与鉴权检查、Pages 部署。两服务部署非原子操作，失败需查看 Actions 并回滚对应版本。
