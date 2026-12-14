/**
 * 对话面板（W-09）：真正的文字对话 UI。
 *
 * 只做展示与意图上报：轮次、超时、取消、迟到隔离、模型选择都在主进程的
 * ConversationService 与 ConversationSession 里完成，这里不复制决策逻辑。
 */
import type { HostStatus, TranscriptEntry } from '../../shared/ipc.ts';
import { budgetHint } from '../../core/safety/usage.ts';

const api = window.xiaomu;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let status: HostStatus | null = null;
let rendering = '';
let sending = false;
let settingsOpen = false;

const transcriptEl = $('transcript');
const emptyEl = $('empty');
const input = $('input') as HTMLTextAreaElement;
const noteEl = $('note');
const usageEl = $('usage');

function setNote(message: string, isError = false): void {
  noteEl.textContent = message;
  noteEl.classList.toggle('error', isError);
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN');
}

function renderAttachment(chat: HostStatus['chat']): void {
  const container = $('attachment');
  const pending = chat.pendingImage;
  if (!pending) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  $('attachment-label').textContent = `待发送截图 · ${formatTime(pending.capturedAt)} · ${pending.sourceLabel} · ${pending.width}×${pending.height}`;
}

function render(next: HostStatus): void {
  status = next;
  const chat = next.chat;

  $('chip-model').textContent = chat.isMock ? '模拟服务' : `真实服务 · ${chat.modelName ?? ''}`;
  $('chip-model').classList.toggle('on', !chat.isMock);
  $('chip-paused').classList.toggle('on', chat.paused);
  $('chip-muted').classList.toggle('on', next.settings.muted);

  const signature = JSON.stringify([chat.transcript, chat.active, chat.lastError]);
  if (signature !== rendering) {
    rendering = signature;
    renderTranscript(chat.transcript, chat.active);
  }

  ($('stop') as HTMLButtonElement).hidden = !chat.active;
  ($('send') as HTMLButtonElement).disabled = chat.active || chat.paused;
  ($('retry') as HTMLButtonElement).hidden = !(chat.lastError?.retryable ?? false);
  renderAttachment(chat);
  timeUsage(chat);
  renderVoice(next.voice);

  if (chat.modelNote) setNote(chat.modelNote);
  else if (chat.lastError) setNote(`失败：${chat.lastError.message}`, true);
  else if (chat.pendingImage) setNote('已附上一张截图：发送时会明确随本轮发出，取消或移除则不会外发。');
  else if (chat.lastVisionSummary) {
    setNote(
      `上次看屏：${formatTime(chat.lastVisionSummary.capturedAt)} · ${chat.lastVisionSummary.text.slice(0, 48)}${
        chat.lastVisionSummary.text.length > 48 ? '…' : ''
      }（原图未保留；问「现在呢」需要重新截图）`,
    );
  } else if (!chat.active) setNote('只发送文字与本轮确认过的截图；不会发送音频或剪贴板内容。');
}

function timeUsage(chat: HostStatus['chat']): void {
  const usage = chat.usage;
  const parts: string[] = [];
  if (usage.totalTokens !== undefined) parts.push(`本轮 ${usage.totalTokens} tokens`);
  else if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    parts.push(`本轮 输入 ${usage.inputTokens ?? '?'} / 输出 ${usage.outputTokens ?? '?'}`);
  }
  const today = chat.today;
  parts.push(`今日 ${today.calls} 次 · ${today.totalTokens} tokens`);
  if (today.unknownUsageCalls > 0) parts.push(`${today.unknownUsageCalls} 次用量未知`);
  parts.push(budgetHint(today, chat.tokenBudget));
  usageEl.textContent = parts.join(' · ');
}

function renderVoice(voice: HostStatus['voice']): void {
  const audioLine = $('voice-line');
  const parts = [`语音 ${voice.isMock ? '模拟' : '真实'}`];
  if (voice.speaking) parts.push('播报中');
  else if (voice.queued > 0) parts.push(`待播 ${voice.queued} 句`);
  if (voice.lastError) parts.push(`错误：${voice.lastError}`);
  audioLine.textContent = parts.join(' · ');
  ($('stop-speech') as HTMLButtonElement).hidden = !voice.speaking && voice.queued === 0;
}

function renderTranscript(entries: TranscriptEntry[], active: boolean): void {
  transcriptEl.innerHTML = '';
  emptyEl.style.display = entries.length === 0 ? 'block' : 'none';
  const nearBottom = isNearBottom();
  for (const entry of entries) {
    const wrapper = document.createElement('div');
    wrapper.className = `msg ${entry.role}`;
    const body = document.createElement('div');
    body.className = 'body';
    if (!entry.final && entry.role === 'assistant') body.classList.add('cursor');
    body.textContent = entry.text;
    wrapper.append(body);

    const meta = document.createElement('div');
    meta.className = 'meta';
    if (entry.role === 'assistant') {
      const imageNote = entry.withImage
        ? `本轮使用了截图${entry.imageCapturedAt ? `（${formatTime(entry.imageCapturedAt)}）` : ''}`
        : '本轮未使用截图';
      meta.textContent = entry.final
        ? `小沐${entry.modelId ? ` · ${entry.modelId}` : ''} · ${imageNote}`
        : entry.withImage
          ? '正在看图并回复…'
          : '正在回复…';
    } else if (entry.role === 'error') {
      meta.textContent = `${entry.errorCode ?? 'error'}${entry.retryable ? ' · 可重试' : ''}`;
    } else if (entry.role === 'user') {
      meta.textContent = entry.withImage ? '你 · 含截图' : '你';
    }
    if (meta.textContent) wrapper.append(meta);
    transcriptEl.append(wrapper);
  }
  if (nearBottom) transcriptEl.scrollIntoView({ block: 'end' });
  if (active) transcriptEl.scrollIntoView({ block: 'end' });
}

function isNearBottom(): boolean {
  const main = transcriptEl.parentElement;
  if (!main) return true;
  return main.scrollTop + main.clientHeight >= main.scrollHeight - 40;
}

async function send(): Promise<void> {
  if (sending) return;
  const text = input.value.trim();
  if (!text) return;
  sending = true;
  setNote('');
  input.value = '';
  autoGrow();
  try {
    const result = await api.chat.send(text);
    if (!result.ok) {
      setNote(
        result.reason === 'paused' ? '已暂停，恢复后才能提问。' : `无法发送：${result.reason ?? '未知原因'}`,
        true,
      );
      input.value = text;
    }
  } catch (error) {
    setNote(`发送失败：${(error as Error).message}`, true);
  } finally {
    sending = false;
    input.focus();
  }
}

function autoGrow(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(120, Math.max(42, input.scrollHeight))}px`;
}

// ------------------------------------------------------------------ 事件绑定

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send();
  }
});
input.addEventListener('input', autoGrow);
$('send').addEventListener('click', () => void send());
$('capture').addEventListener('click', async () => {
  const result = await api.capture.open();
  if (!result.ok) setNote(`无法打开看屏幕：${result.error ?? '未知原因'}`, true);
});
$('attachment-remove').addEventListener('click', async () => {
  const next = await api.chat.clearImage();
  status = next;
  render(next);
  setNote('已移除待发送的截图，不会外发。');
});
$('stop').addEventListener('click', () => {
  void api.chat.stop();
  setNote('已停止本轮；后续到达的内容不会显示。');
});
$('retry').addEventListener('click', async () => {
  const result = await api.chat.retry();
  if (!result.ok) setNote(`无法重试：${result.reason ?? '未知原因'}`, true);
});
$('new-session').addEventListener('click', async () => {
  await api.chat.newSession();
  setNote('已开始新会话：短期上下文已清空。');
  input.focus();
});
$('close').addEventListener('click', () => void api.host.closeBubble());
$('toggle-muted').addEventListener('click', () => void api.host.setMuted(!status?.settings.muted));
$('toggle-paused').addEventListener('click', () => void api.host.setPaused(!status?.settings.paused));

$('stop-speech').addEventListener('click', async () => {
  await api.voice.stop();
  setNote('已停止播报；文字仍然保留在气泡里。');
});

// ------------------------------------------------------------------ 按住说话

let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordingChunks: BlobPart[] = [];
let recordingStartedAt = 0;

function releaseRecordingStream(): void {
  recordingStream?.getTracks().forEach((track) => track.stop());
  recordingStream = null;
}

async function startRecording(): Promise<void> {
  if (recorder && recorder.state === 'recording') return;
  if (status?.settings.paused) {
    setNote('已暂停：恢复后才能说话。', true);
    return;
  }
  // 抢话：先停旧播报/当前回答，再开始采集，避免录进自己的声音。
  await api.voice.stop();
  await api.chat.stop();
  setNote('录音中…松开结束（松手后才会转写并发送）');
  try {
    recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    setNote(`无法使用麦克风：${(error as Error).message}（仍可继续打字）`, true);
    releaseRecordingStream();
    return;
  }
  // 设备被拔出/被系统收回：取消这次录音，不自动重录（AUD-01）。
  const track = recordingStream.getAudioTracks()[0];
  track?.addEventListener('ended', () => {
    if (recorder?.state === 'recording') {
      recorder.stop();
      setNote('麦克风已断开：这次录音已取消，不会提交；可以重新按住说话或打字。', true);
    }
  });
  recordingChunks = [];
  recorder = new MediaRecorder(recordingStream);
  recorder.onerror = () => {
    releaseRecordingStream();
    setNote('录音出错：本次录音已丢弃，不会提交（不自动重录）。', true);
  };
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) recordingChunks.push(event.data);
  };
  recorder.onstop = async () => {
    releaseRecordingStream();
    const blob = new Blob(recordingChunks, { type: recorder?.mimeType || 'audio/webm' });
    recordingChunks = [];
    const seconds = ((performance.now() - recordingStartedAt) / 1000).toFixed(1);
    if (blob.size < 1_000) {
      setNote(`没有录到声音（${seconds}s）：不提交、不产生请求。`);
      return;
    }
    setNote(`转写中…（${seconds}s 录音，只在内存里）`);
    try {
      const buffer = await blob.arrayBuffer();
      const result = await api.voice.submitClip(buffer, blob.type || 'audio/webm');
      if (!result.ok) setNote(`语音未发送：${result.message ?? result.reason ?? '未知原因'}（仍可打字）`, true);
      else setNote(`已转写并发送：${result.text ?? ''}`);
    } catch (error) {
      setNote(`语音处理失败：${(error as Error).message}`, true);
    }
  };
  recordingStartedAt = performance.now();
  recorder.start();
}

function stopRecording(): void {
  if (recorder && recorder.state === 'recording') recorder.stop();
}

const micButton = $('mic') as HTMLButtonElement;
micButton.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  micButton.textContent = '🔴';
  void startRecording();
});
micButton.addEventListener('pointerup', (event) => {
  event.preventDefault();
  micButton.textContent = '🎤';
  stopRecording();
});
micButton.addEventListener('pointerleave', () => {
  micButton.textContent = '🎤';
  stopRecording();
});

// 失焦即取消录音（PRD AUD-01：失焦或设备断开取消录音，不自动重录）。
window.addEventListener('blur', () => {
  if (recorder && recorder.state === 'recording') {
    stopRecording();
    setNote('窗口失焦：这次录音已取消，不会提交。', true);
  }
});

// ------------------------------------------------------------------ 模型设置

async function loadConfig(): Promise<void> {
  const view = await api.chat.getModelConfig();
  ($('base-url') as HTMLInputElement).value = view.baseUrl ?? '';
  ($('model-name') as HTMLInputElement).value = view.model ?? '';
  ($('api-key') as HTMLInputElement).value = '';
  const budgetInput = $('token-budget') as HTMLInputElement;
  budgetInput.value = status?.settings.tokenBudget ? String(status.settings.tokenBudget) : '';
  ($('stt-model') as HTMLInputElement).value = status?.settings.sttModel ?? '';
  ($('tts-model') as HTMLInputElement).value = status?.settings.ttsModel ?? '';
  ($('tts-voice') as HTMLInputElement).value = status?.settings.ttsVoice ?? '';
  $('settings-hint').textContent = view.encryptionAvailable
    ? '密钥保存在系统凭据存储（加密后落盘），不会写入设置文件或日志。'
    : '当前系统不支持加密存储，无法保存密钥；仍可使用模拟服务。';
  $('model-line').textContent = view.hasApiKey ? '已保存密钥' : '尚未保存密钥';
}

$('settings-toggle').addEventListener('click', async () => {
  settingsOpen = !settingsOpen;
  $('settings').classList.toggle('open', settingsOpen);
  if (settingsOpen) await loadConfig();
});

$('save-model').addEventListener('click', async () => {
  const baseUrl = ($('base-url') as HTMLInputElement).value.trim();
  const model = ($('model-name') as HTMLInputElement).value.trim();
  const apiKey = ($('api-key') as HTMLInputElement).value.trim();
  const result = await api.chat.setModelConfig({ baseUrl, model, apiKey });
  if (!result.ok) {
    setNote(`保存失败：${result.error ?? '未知错误'}`, true);
    return;
  }
  ($('api-key') as HTMLInputElement).value = '';
  setNote('已保存配置。发送一条消息即可验证真实服务是否可用。');
  await loadConfig();
});

$('clear-model').addEventListener('click', async () => {
  await api.chat.clearModelConfig();
  setNote('已清除密钥与真实服务配置，回到模拟服务。');
  await loadConfig();
});

$('save-budget').addEventListener('click', async () => {  const raw = ($('token-budget') as HTMLInputElement).value.trim();
  const budget = raw === '' ? null : Number(raw);
  if (budget !== null && (!Number.isFinite(budget) || budget <= 0)) {
    setNote('用量上限必须是大于 0 的整数；留空表示不限制。', true);
    return;
  }
  const next = await api.settings.setTokenBudget(budget);
  status = next;
  render(next);
  setNote(budget === null ? '已取消用量上限。' : `已设置今日上限 ${budget} tokens。`);
});

$('save-speech').addEventListener('click', async () => {
  const next = await api.settings.setSpeechConfig({
    sttModel: ($('stt-model') as HTMLInputElement).value.trim(),
    ttsModel: ($('tts-model') as HTMLInputElement).value.trim(),
    ttsVoice: ($('tts-voice') as HTMLInputElement).value.trim(),
  });
  status = next;
  render(next);
  setNote(
    next.voice.isMock
      ? '已保存语音配置；当前仍是模拟语音（未配置服务地址/密钥时不会外发音频）。'
      : '已保存语音配置，已切换到真实语音服务。',
  );
});

api.host.onStatus(render);
void api.host.getState().then(render);
input.focus();
