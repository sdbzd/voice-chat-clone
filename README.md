# Voice Chat Clone

轻量级中文语音对话，支持自定义音色、流式回复、分句播放、自动断句和连续对话。

## 部署（Cloudflare 原生 Git 集成）

前端静态文件与 API 由同一 Worker 版本提供，使用同源请求；无需 GitHub 保存任何 Cloudflare 或上游 API Token。

1. 在 Cloudflare 控制台打开现有 Worker `voice-chat-clone`，进入 Settings → Build，连接 GitHub 仓库 `sdbzd/voice-chat-clone`，仅授权此仓库。
2. Production branch: `master`；Root directory: `worker`；Build command: `npm test`；Deploy command: `npx wrangler deploy`。构建使用 Node 22；关闭非生产分支自动部署。保留现有路由及域名，确认 Worker 名称与 wrangler.toml 一致。
3. 在 Worker 的 Settings → Variables and Secrets 设置运行时 Secret `APP_ACCESS_TOKEN`（随机长令牌），保留现有 `GROQ_API_KEY`、`FISH_API_KEY`、`API_PROXY_KEY`（如已配置）。可设置 `DEFAULT_CHAT_MODEL`、`ALLOWED_ORIGINS`。切勿把这些值写入仓库或聊天。可按需配置 `VOICE_LIMITER` 限流绑定，未绑定时不提供分布式限流。
4. 配置完成后才合并待发布 PR。生产分支推送触发 Cloudflare 构建、测试及部署。GitHub Actions 仅做无密钥测试。建议在 GitHub 保护 master 并要求测试通过，限制可写权限。
5. 从 Worker 当前地址 `https://voice-chat-clone.sdbzd3.workers.dev/` 打开新界面，输入访问令牌。验证未授权 API 返回 401、授权后配置正常、录音和播放正常。旧 Pages 不删除，也不自动迁移；旧客户端与新鉴权可能不兼容，请使用 Worker 新入口。
6. 若出现故障，在 Cloudflare Deployments 回滚至上一版本。旧 Pages 保留供迁移检查，不作为新版入口。

## 本地测试

Node.js 22，进入 worker 后执行 `npm ci`、`npm test`；`npx wrangler dev` 预览同源前端和 API。真实语音服务需要本地未跟踪的运行时变量文件或 Cloudflare Secrets。

## 使用

点击麦克风开始录音，再次点击结束；也可自动断句或文字输入。连续对话需要主动启用；停止按钮退出连续模式。只有用户确认授权并上传音频后才克隆私有音色，音色 ID 保存在当前浏览器。自动播放受设备权限影响，必要时手动点击播放。静态资源与 API 同版本发布，不需要独立 Pages 构建。

## 安全

GitHub 不存放运行时 Secrets。原生集成仍允许经过授权的代码在 Worker 运行时访问 Secrets，因此必须审查生产代码和构建依赖。若曾创建 GitHub 部署 Token，可在确认迁移成功后撤销。实际部署、语音延迟与第三方额度需在目标账户验证。
