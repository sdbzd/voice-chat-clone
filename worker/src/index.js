/**
 * Voice Chat Clone — Cloudflare Worker
 *
 * API 路由:
 *   POST /api/asr    语音识别 (Groq Whisper)
 *   POST /api/chat   LLM 对话 (Groq / via API Proxy Hub)
 *   POST /api/clone  声音克隆 (Fish Audio)
 *   POST /api/tts    克隆音色 TTS (Fish Audio)
 *   GET  /api/config 客户端配置
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, Authorization',
  'Cache-Control': 'no-store',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : json({error:'Not Found'},404);
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || 'https://voice-chat-clone.pages.dev').split(',').map(x => x.trim());
    if (origin && origin !== url.origin && !allowed.includes(origin)) return new Response('Forbidden origin', {status:403});
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    try {
      if (!['/api/asr','/api/chat','/api/clone','/api/tts','/api/config'].includes(url.pathname)) return json({error:'Not Found'},404);
      if (request.method !== (url.pathname === '/api/config' ? 'GET' : 'POST')) return json({error:'Method not allowed'},405);
      if (!env.APP_ACCESS_TOKEN) return json({error:'Service access not configured'},503);
      if (request.headers.get('Authorization') !== 'Bearer ' + env.APP_ACCESS_TOKEN) return json({error:'Unauthorized'},401);
      if (env.VOICE_LIMITER && !(await env.VOICE_LIMITER.limit({key:request.headers.get('CF-Connecting-IP') || 'unknown'})).success) return json({error:'Too many requests'},429);
      if (request.method === 'POST') {
        const max = ['/api/asr','/api/clone'].includes(url.pathname) ? 12*1024*1024 : 128*1024;
        const length = Number(request.headers.get('Content-Length') || 0);
        if (length > max) return json({error:'Payload too large'},413);
        const reader = request.body?.getReader();
        if (!reader) return json({error:'Missing body'},400);
        const chunks=[]; let size=0;
        while (true) {const {done,value}=await reader.read(); if(done)break; size+=value.byteLength; if(size>max){await reader.cancel();return json({error:'Payload too large'},413);} chunks.push(value);}
        request = new Request(request.url,{method:request.method,headers:request.headers,body:new Blob(chunks),signal:request.signal});
      }
      switch (url.pathname) {
        case '/api/asr':    return await handleASR(request, env);
        case '/api/chat':   return await handleChat(request, env);
        case '/api/clone':  return await handleClone(request, env);
        case '/api/tts':    return await handleTTS(request, env);
        case '/api/config': return await handleConfig(env);
        default:            return json({ error: 'Not Found' }, 404);
      }
    } catch (e) {
      return json({ error: e.name === 'TimeoutError' ? 'Upstream timeout' : 'Request failed' }, e.name === 'TimeoutError' ? 504 : 500);
    }
  },
};

// ─── 配置 ─────────────────────────────────────────────────────────────────────

async function handleConfig(env) {
  return json({
    asr_backends: [...(env.API_PROXY_KEY?['hf_whisper']:[]),...(env.GROQ_API_KEY?['groq_whisper']:[])],
    default_asr_backend: env.GROQ_API_KEY ? 'groq_whisper' : 'hf_whisper',
    default_asr_model: 'whisper-large-v3-turbo',
    chat_models: [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'qwen/qwen3-32b',
    ],
    default_chat_model: env.DEFAULT_CHAT_MODEL || 'llama-3.3-70b-versatile',
    fish_available: !!env.FISH_API_KEY,
    proxy_available: !!env.API_PROXY_KEY,
  });
}

// ─── ASR: 语音 → 文字 ─────────────────────────────────────────────────────────
// 支持两个后端: hf_whisper (通过 API Proxy Hub) 或 groq_whisper (直接走 Groq)

async function handleASR(request, env) {
  const formData = await request.formData();
  const audio = formData.get('audio');
  const backend = formData.get('backend') || (env.GROQ_API_KEY ? 'groq_whisper' : 'hf_whisper');

  if (!(audio instanceof Blob) || !audio.size || !audio.type.startsWith('audio/')) return json({error:'Invalid audio'},400);

  if (backend === 'hf_whisper' && env.API_PROXY_KEY) {
    try { const response = await hfWhisperASR(audio, env.API_PROXY_KEY); if(response.ok || !env.GROQ_API_KEY || (response.status < 500 && ![408,429].includes(response.status))) return response; } catch(e) { if(!env.GROQ_API_KEY) throw e; }
    return groqWhisperASR(audio, env.GROQ_API_KEY);
  }

  if (backend === 'groq_whisper' && env.GROQ_API_KEY) {
    return groqWhisperASR(audio, env.GROQ_API_KEY);
  }

  return json({
    error: `无可用的 ASR 后端 (backend=${backend}, proxy=${!!env.API_PROXY_KEY}, groq=${!!env.GROQ_API_KEY})`,
  }, 400);
}

async function groqWhisperASR(audio, apiKey) {
  const body = new FormData();
  body.append('file', audio, audio.name || 'recording.webm');
  body.append('model', 'whisper-large-v3-turbo');
  body.append('language', 'zh');
  body.append('response_format', 'json');

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: { Authorization: `Bearer ${apiKey}` },
    body,
  });

  if (!res.ok) {
    await res.body?.cancel();
    return json({ error: 'Groq ASR 失败' }, res.status);
  }

  const result = await res.json();
  return json({ text: (result.text || '').trim() });
}

async function hfWhisperASR(audio, proxyKey) {
  // HF Inference API: 直接用原始音频字节 POST
  const audioBytes = await audio.arrayBuffer();

  const res = await fetch(
    'https://api-proxy-hub.sdbzd3.workers.dev/hfi/models/openai/whisper-large-v3-turbo',
    {
      method: 'POST',
    signal: AbortSignal.timeout(45000),
      headers: {
        'X-API-Key': proxyKey,
        'Content-Type': audio.type || 'audio/webm',
      },
      body: audioBytes,
    }
  );

  if (!res.ok) {
    await res.body?.cancel();
    return json({ error: 'HF ASR 失败' }, res.status);
  }

  const result = await res.json();
  return json({ text: (result.text || '').trim() });
}

// ─── CHAT: LLM 对话 ───────────────────────────────────────────────────────────

async function handleChat(request, env) {
  const { messages, model, stream = false } = await request.json();
  if(typeof stream !== 'boolean') return json({error:'Invalid stream'},400);
  if (!Array.isArray(messages) || messages.length > 21 || !messages.length || messages.some(m=>!m || !['system','user','assistant'].includes(m.role) || typeof m.content !== 'string' || m.content.length > 4000)) return json({error:'Invalid messages'},400);
  if (model != null && (typeof model !== 'string' || !/^[a-zA-Z0-9_./:-]{1,120}$/.test(model))) return json({error:'Invalid model'},400);
  const chatModel = model || env.DEFAULT_CHAT_MODEL || 'llama-3.3-70b-versatile';

  // 优先走 API Proxy Hub（经你已有的网关）
  if (env.API_PROXY_KEY) {
    try {const response = await proxyChat(messages, chatModel, env.API_PROXY_KEY, stream, request.signal); if(response.ok || !env.GROQ_API_KEY || (response.status < 500 && ![408,429].includes(response.status))) return response;} catch(e){if(!env.GROQ_API_KEY) throw e;}
    return groqChat(messages, env.DEFAULT_CHAT_MODEL || 'llama-3.1-8b-instant', env.GROQ_API_KEY, stream, request.signal);
  }

  // 默认走 Groq
  if(!env.GROQ_API_KEY) return json({error:'No chat provider configured'},503);
  return groqChat(messages, chatModel, env.GROQ_API_KEY, stream, request.signal);
}

async function groqChat(messages, model, apiKey, stream, signal) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
      max_tokens: 512,
      stream,
    }),
  });

  if (!res.ok) {
    await res.body?.cancel();
    return json({ error: 'Groq Chat 失败' }, res.status);
  }

  if (stream && res.headers.get('content-type')?.includes('text/event-stream')) return new Response(res.body,{headers:{...CORS,'Content-Type':'text/event-stream; charset=utf-8'}});
  const data = await res.json();
  return json({ text: data.choices[0].message.content });
}

async function proxyChat(messages, model, proxyKey, stream, signal) {
  // 通过 API Proxy Hub 走你已有的 LLM 线路
  const res = await fetch('https://api-proxy-hub.sdbzd3.workers.dev/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': proxyKey,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
      max_tokens: 512,
      stream,
    }),
  });

  if (!res.ok) {
    await res.body?.cancel();
    return json({ error: 'Proxy Chat 失败' }, res.status);
  }

  if (stream && res.headers.get('content-type')?.includes('text/event-stream')) return new Response(res.body,{headers:{...CORS,'Content-Type':'text/event-stream; charset=utf-8'}});
  const data = await res.json();
  return json({ text: data.choices[0].message.content });
}

// ─── CLONE: 上传音频 → 克隆声音 → 获得 voice_id (Fish Audio) ─────────────────

async function handleClone(request, env) {
  if (!env.FISH_API_KEY) {
    return json({ error: '未配置 FISH_API_KEY' }, 400);
  }

  const formData = await request.formData();
  const audio = formData.get('audio');

  if (!(audio instanceof Blob) || !audio.size || !audio.type.startsWith('audio/')) return json({error:'Invalid audio'},400);

  const name = formData.get('name') || `voice_${Date.now()}`;

  const body = new FormData();
  if (formData.get('consent') !== 'yes') return json({error:'Voice consent required'},400);
  body.append('voices', audio, audio.name || 'voice.wav');
  body.append('title', String(name).slice(0,80));
  body.append('type','tts');
  body.append('train_mode','fast');
  body.append('visibility','private');

  const res = await fetch('https://api.fish.audio/model', {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: { Authorization: `Bearer ${env.FISH_API_KEY}` },
    body,
  });

  if (!res.ok) {
    await res.body?.cancel();
    return json({ error: 'Fish Audio 克隆失败' }, res.status);
  }

  const result = await res.json();
  return json({
    voice_id: result._id || result.id || result.voice_id,
    name: result.title || name,
  });
}

// ─── TTS: 文本 → 语音 (带克隆音色 via Fish Audio) ─────────────────────────────

async function handleTTS(request, env) {
  if (!env.FISH_API_KEY) {
    return json({ error: '未配置 FISH_API_KEY，前端可回退到浏览器原生 TTS' }, 400);
  }

  const { text, voice_id } = await request.json();
  if (typeof text !== 'string' || !text.trim() || text.length > 4000 || typeof voice_id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(voice_id)) {
    return json({ error: '缺少 text 或 voice_id' }, 400);
  }

  const res = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.FISH_API_KEY}`,
    },
    body: JSON.stringify({
      text,
      reference_id: voice_id,
      format: 'mp3',
      latency: 'balanced',
    }),
  });

  if (!res.ok) {
    await res.body?.cancel();
    return json({ error: 'Fish Audio TTS 失败' }, res.status);
  }

  return new Response(res.body, {
    headers: {
      ...CORS,
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-store',
    },
  });
}
