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

// ------------------------------------------------------------------ 模型设置

async function loadConfig(): Promise<void> {
  const view = await api.chat.getModelConfig();
  ($('base-url') as HTMLInputElement).value = view.baseUrl ?? '';
  ($('model-name') as HTMLInputElement).value = view.model ?? '';
  ($('api-key') as HTMLInputElement).value = '';
  const budgetInput = $('token-budget') as HTMLInputElement;
  budgetInput.value = status?.settings.tokenBudget ? String(status.settings.tokenBudget) : '';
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

$('save-budget').addEventListener('click', async () => {
  const raw = ($('token-budget') as HTMLInputElement).value.trim();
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

api.host.onStatus(render);
void api.host.getState().then(render);
input.focus();
