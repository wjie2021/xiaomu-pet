/**
 * 真实模型验收工具（W-30）。
 *
 * 这是**测试工具**，只在 `--real-check` / `--configure-model` 显式模式下运行，
 * 不进入正常启动与 smoke 路径；密钥只从环境变量读入内存，不写盘、不进日志。
 * 配置 GUI 时通过 CredentialStore 写入系统凭据存储（系统加密）。
 * 边界规则 B4 对该文件的例外见 docs/workspace-governance.md。
 *
 * 用法（密钥只从环境变量读取，不落盘、不进日志）：
 *   XIAOMU_MODEL_BASE_URL=https://…/v1 \
 *   XIAOMU_MODEL_NAME=mimo2.6flash \
 *   XIAOMU_MODEL_API_KEY=… \
 *   node scripts/electron-run.mjs --real-check [--image]
 *
 *   node scripts/electron-run.mjs --configure-model   # 写入设置 + 系统凭据存储，供 GUI 使用
 *
 * 输出为一行 JSON 摘要（不含密钥）；退出码 0 表示文字对话与上下文通过。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { OpenAiCompatibleModel } from '../core/adapters/openai-compatible.ts';
import { OpenAiCompatibleSpeechToText, OpenAiCompatibleTextToSpeech } from '../core/adapters/openai-speech.ts';
import { SpeechError } from '../core/adapters/speech.ts';
import { ConversationSession, type SessionEvent } from '../core/conversation/session.ts';
import type { ModelUsage } from '../core/adapters/types.ts';
import { SettingsStore } from './settings-store.ts';
import { CredentialStore } from './credentials.ts';
import { PetService } from './pet-service.ts';
import { loadSkins } from './skin-loader.ts';
import { UsageStore } from './usage-store.ts';
import { MemoryStore } from '../core/memory/store.ts';
import { ConversationService } from './conversation-service.ts';

interface EnvConfig {
  baseUrl: string;
  modelName: string;
  apiKey: string;
}

interface Collected {
  startedAt: number;
  firstChunkMs: number | null;
  finalText: string;
  error: { code: string; message: string } | null;
}

interface TurnResult {
  name: string;
  ok: boolean;
  firstChunkMs: number | null;
  totalMs: number;
  textPreview: string;
  text: string;
  errorCode: string | null;
  errorMessage: string | null;
  usage: ModelUsage;
}

function readEnv(): EnvConfig | { error: string } {
  const baseUrl = process.env.XIAOMU_MODEL_BASE_URL?.trim() ?? '';
  const modelName = process.env.XIAOMU_MODEL_NAME?.trim() ?? '';
  const apiKey = process.env.XIAOMU_MODEL_API_KEY?.trim() ?? '';
  if (!baseUrl || !modelName || !apiKey) {
    return {
      error:
        '缺少环境变量：XIAOMU_MODEL_BASE_URL / XIAOMU_MODEL_NAME / XIAOMU_MODEL_API_KEY（密钥只从环境变量读）',
    };
  }
  return { baseUrl, modelName, apiKey };
}

function baseHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return '(invalid)';
  }
}

function preview(text: string, max = 140): string {
  return text.replace(/\s+/g, ' ').slice(0, max);
}

function makeSession(model: OpenAiCompatibleModel, collected: Collected): ConversationSession {
  return new ConversationSession({
    model,
    config: { firstChunkTimeoutMs: 30_000 },
    onEvent: (event: SessionEvent) => {
      if (event.type === 'turnText' && !event.final && collected.firstChunkMs === null) {
        collected.firstChunkMs = Date.now() - collected.startedAt;
      }
      if (event.type === 'turnFinished') collected.finalText = event.text;
      if (event.type === 'turnFailed') collected.error = { code: event.code, message: event.message };
    },
  });
}

async function waitIdle(session: ConversationSession, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!session.status().active) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function errorOf(collected: Collected): { code: string; message: string } | null {
  return collected.error;
}

async function runTurn(
  session: ConversationSession,
  collected: Collected,
  name: string,
  userText: string,
  options: { image?: { dataUrl: string; mime: string } } = {},
): Promise<TurnResult> {
  collected.startedAt = Date.now();
  collected.firstChunkMs = null;
  collected.finalText = '';
  collected.error = null;

  const submitted = session.submit(userText, {
    ...(options.image
      ? { image: { ...options.image, capturedAt: new Date().toISOString(), sourceLabel: 'real-check' } }
      : {}),
  });
  if (!submitted.ok) {
    return {
      name,
      ok: false,
      firstChunkMs: null,
      totalMs: 0,
      textPreview: '',
      text: '',
      errorCode: submitted.reason ?? 'submit_failed',
      errorMessage: '无法提交',
      usage: {},
    };
  }
  const idle = await waitIdle(session, 90_000);
  const status = session.status();
  const error = errorOf(collected);
  const ok = idle && !error && collected.finalText.length > 0;
  return {
    name,
    ok,
    firstChunkMs: collected.firstChunkMs,
    totalMs: Date.now() - collected.startedAt,
    textPreview: preview(error ? error.message : collected.finalText),
    text: collected.finalText,
    errorCode: error?.code ?? null,
    errorMessage: error?.message ?? null,
    usage: { ...status.usage },
  };
}

function imagePayload(): { dataUrl: string; mime: string } | null {
  const candidate = path.join(app.getAppPath(), 'assets', 'icons', 'app.png');
  if (!existsSync(candidate)) return null;
  try {
    const bytes = readFileSync(candidate);
    return { dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, mime: 'image/png' };
  } catch {
    return null;
  }
}

export async function runRealModelCheck(): Promise<number> {
  const env = readEnv();
  if ('error' in env) {
    console.log(JSON.stringify({ mode: 'real-check', ok: false, error: env.error }));
    return 2;
  }

  const model = new OpenAiCompatibleModel({ baseUrl: env.baseUrl, apiKey: env.apiKey, model: env.modelName });
  const collected: Collected = { startedAt: 0, firstChunkMs: null, finalText: '', error: null };
  const session = makeSession(model, collected);

  const turns: TurnResult[] = [];
  const first = await runTurn(session, collected, 'chat', '用一句话解释「先给结论」是什么意思，再给一个例子。');
  turns.push(first);

  let contextOk = false;
  let second: TurnResult | null = null;
  let contextMessages: string[] = [];
  if (first.ok) {
    // 诊断：第二轮请求实际包含哪些角色（只记角色与字符数，不记内容）
    contextMessages = session.debugMessages('我刚才问的是什么？用一句话复述。').map((message) => `${message.role}:${message.content.length}`);
    second = await runTurn(session, collected, 'context', '我刚才问的是什么？用一句话复述。');
    turns.push(second);
    contextOk = second.ok && /先给结论/.test(second.text);
  }

  // 失败路径：故意用不存在的模型，确认错误可读、不会伪装成功
  const badModel = new OpenAiCompatibleModel({
    baseUrl: env.baseUrl,
    apiKey: env.apiKey,
    model: 'definitely-not-a-real-model-for-error-path',
  });
  const badCollected: Collected = { startedAt: 0, firstChunkMs: null, finalText: '', error: null };
  const bad = await runTurn(makeSession(badModel, badCollected), badCollected, 'error-path', '你好');
  turns.push(bad);

  const wantImage = process.argv.includes('--image');
  const image = wantImage ? imagePayload() : null;
  let vision: TurnResult | null = null;
  if (image) {
    const visionModel = new OpenAiCompatibleModel({ baseUrl: env.baseUrl, apiKey: env.apiKey, model: env.modelName });
    const visionCollected: Collected = { startedAt: 0, firstChunkMs: null, finalText: '', error: null };
    vision = await runTurn(makeSession(visionModel, visionCollected), visionCollected, 'vision', '这张图片主要是什么颜色？只用一句话回答。', {
      image,
    });
    turns.push(vision);
  }

  const wantSpeech = process.argv.includes('--speech');
  const speech = wantSpeech ? await runSpeechProbe(env) : 'not-tested';
  const wantAppChat = process.argv.includes('--app-chat');
  const appChat = wantAppChat ? await runAppChat(env) : 'not-tested';

  const summary = {
    mode: 'real-check',
    baseHost: baseHost(env.baseUrl),
    model: env.modelName,
    textChat: { ok: first.ok, firstChunkMs: first.firstChunkMs, totalMs: first.totalMs, preview: first.textPreview },
    context: { ok: contextOk, preview: second?.textPreview ?? '', messages: contextMessages },
    errorPath: { ok: !bad.ok, code: bad.errorCode, preview: bad.textPreview },
    vision: vision ? { ok: vision.ok, preview: vision.textPreview, code: vision.errorCode } : 'not-tested',
    speech,
    appChat,
    turns,
    verdict: first.ok && contextOk ? 'pass' : 'fail',
  };
  console.log(JSON.stringify(summary));
  return first.ok && contextOk ? 0 : 1;
}

async function runSpeechProbe(env: EnvConfig): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  const signal = AbortSignal.timeout(45_000);
  try {
    const tts = new OpenAiCompatibleTextToSpeech({
      baseUrl: env.baseUrl,
      apiKey: env.apiKey,
      model: 'mimo-v2.5-tts',
      voice: 'alloy',
    });
    const speech = await tts.synthesize('你好，我是小沐。', { signal });
    result.tts = { ok: true, mime: speech.mime, bytes: speech.audio.byteLength, durationMs: speech.durationMs };
    const stt = new OpenAiCompatibleSpeechToText({
      baseUrl: env.baseUrl,
      apiKey: env.apiKey,
      model: 'mimo-v2.5-asr',
    });
    const transcript = await stt.transcribe({ data: speech.audio, mime: speech.mime }, { signal });
    result.asr = { ok: true, textPreview: preview(transcript.text, 120) };
  } catch (error) {
    const speechError = error instanceof SpeechError ? error : null;
    result.error = {
      code: speechError?.code ?? 'unknown',
      message: (error as Error).message,
    };
  }
  return result;
}

/**
 * 应用层真实对话：走 SettingsStore + CredentialStore + ConversationService（与 GUI 同一路径），
 * 在临时目录里配置，跑完删除临时目录（不碰用户真实配置）。
 */
async function runAppChat(env: EnvConfig): Promise<Record<string, unknown>> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'xiaomu-appcheck-'));
  try {
    const store = new SettingsStore(dir);
    store.patch({ modelBaseUrl: env.baseUrl, modelName: env.modelName });
    const credentials = new CredentialStore(dir);
    credentials.setApiKey(env.apiKey);
    const usage = new UsageStore(dir);
    const memory = new MemoryStore(null);
    const skins = loadSkins(path.join(app.getAppPath(), 'skins')).skins;
    const pet = new PetService({ skins });
    const conversation = new ConversationService({
      pet,
      store,
      credentials,
      usage,
      memory,
      memoryStorageEncrypted: () => credentials.encryptionAvailable(),
      onStatusChanged: () => undefined,
    });
    const initial = conversation.status();
    const started = Date.now();
    const sent = conversation.send('用一句话回答：你现在用的是真实模型吗？');
    const deadline = Date.now() + 60_000;
    let firstChunkMs: number | null = null;
    while (Date.now() < deadline) {
      const chat = conversation.status();
      if (firstChunkMs === null && chat.transcript.some((entry) => entry.role === 'assistant' && !entry.final)) {
        firstChunkMs = Date.now() - started;
      }
      if (!chat.active) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const chat = conversation.status();
    const assistant = [...chat.transcript].reverse().find((entry) => entry.role === 'assistant' && entry.final);
    const ok = sent.ok && !chat.isMock && !!assistant;
    conversation.dispose();
    return {
      ok,
      isMock: initial.isMock,
      modelId: chat.modelId,
      firstChunkMs,
      totalMs: Date.now() - started,
      preview: preview(
        assistant?.text ??
          (typeof chat.lastError === 'string' ? chat.lastError : chat.lastError?.message ?? ''),
      ),
      usage: chat.today,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 把环境变量里的模型配置写入设置与系统凭据存储，供 GUI 使用。 */
export function configureModelFromEnv(): number {
  const env = readEnv();
  if ('error' in env) {
    console.log(JSON.stringify({ mode: 'configure-model', ok: false, error: env.error }));
    return 2;
  }
  const userData = app.getPath('userData');
  const store = new SettingsStore(userData);
  const credentials = new CredentialStore(userData);
  if (!credentials.encryptionAvailable()) {
    console.log(JSON.stringify({ mode: 'configure-model', ok: false, error: '系统凭据存储不可用，拒绝保存密钥' }));
    return 3;
  }
  credentials.setApiKey(env.apiKey);
  const settings = store.patch({ modelBaseUrl: env.baseUrl, modelName: env.modelName });
  console.log(
    JSON.stringify({
      mode: 'configure-model',
      ok: true,
      baseHost: baseHost(env.baseUrl),
      model: settings.modelName,
      hasApiKey: credentials.hasApiKey(),
      credentialFile: path.basename(credentials.filePath),
      settingsFile: path.basename(store.filePath),
    }),
  );
  return 0;
}
