/**
 * 平台风险样机（W-04）：截图预览 / 录放音打断 / 多屏 DPI / 权限决策。
 * 只用于验证技术路径，不是产品界面；所有内容留在本机内存。
 */
import type { CaptureResult, CaptureSourceInfo, LabStats } from '../../shared/ipc.ts';

const api = window.xiaomu;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ---------------------------------------------------------------- 显示器 / DPI

async function refreshDisplays(): Promise<void> {
  const displays = await api.displays.list();
  const tbody = $('displays');
  tbody.innerHTML = '';
  for (const display of displays) {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td>${display.label}${display.primary ? '（主）' : ''}</td>
      <td>${display.workArea.width}×${display.workArea.height} @ ${display.workArea.x},${display.workArea.y}</td>
      <td>${display.scaleFactor}×</td>`;
    tbody.append(row);
  }
}

// ---------------------------------------------------------------- 截图与预览

let sources: CaptureSourceInfo[] = [];
let pending: CaptureResult | null = null;

async function refreshSources(): Promise<void> {
  const list = $('sources');
  list.innerHTML = '<div class="item"><span class="name">枚举中…</span></div>';
  try {
    sources = await api.lab.listSources();
    list.innerHTML = '';
    for (const source of sources) {
      const item = document.createElement('div');
      item.className = 'item';
      item.dataset.id = source.id;
      item.title = source.name;
      const thumb = document.createElement('img');
      thumb.src = source.thumbnail;
      thumb.alt = '';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${source.kind === 'screen' ? '屏幕' : '窗口'} · ${source.name}`;
      item.append(thumb, name);
      item.addEventListener('click', () => void preview(source.id, item));
      list.append(item);
    }
    $('source-meta').textContent = `共 ${sources.length} 个来源（屏幕 ${sources.filter((s) => s.kind === 'screen').length} 个）`;
  } catch (error) {
    $('source-meta').textContent = `枚举失败：${(error as Error).message}`;
  }
}

async function preview(sourceId: string, item: HTMLElement): Promise<void> {
  document.querySelectorAll('.item.selected').forEach((node) => node.classList.remove('selected'));
  item.classList.add('selected');
  try {
    pending = await api.lab.capture(sourceId);
    const img = $('preview-img') as HTMLImageElement;
    img.src = pending.dataUrl;
    $('preview').hidden = false;
    $('preview-meta').textContent = `${pending.width}×${pending.height} · 仅存在于内存`;
  } catch (error) {
    $('source-meta').textContent = `截图失败：${(error as Error).message}`;
  }
  await refreshStats();
}

function clearPreview(): void {
  const img = $('preview-img') as HTMLImageElement;
  img.removeAttribute('src');
  $('preview').hidden = true;
  pending = null;
}

async function refreshStats(stats?: LabStats): Promise<void> {
  const current = stats ?? (await api.lab.stats());
  $('capture-stats').textContent = `捕获 ${current.captured} 次 · 确认发送 ${current.sent} 次 · 取消 ${current.cancelled} 次`;
  const denials = current.permissionDenials.length;
  $('permissions').textContent =
    denials === 0 ? '尚未产生权限拒绝' : `已拒绝 ${denials} 次权限请求：${current.permissionDenials.join(', ')}`;
}

$('refresh-sources').addEventListener('click', () => void refreshSources());
$('send').addEventListener('click', async () => {
  if (!pending) return;
  const stats = await api.lab.recordSent();
  clearPreview();
  await refreshStats(stats);
});
$('cancel').addEventListener('click', async () => {
  if (!pending) return;
  const stats = await api.lab.recordCancelled();
  clearPreview();
  await refreshStats(stats);
});

// ---------------------------------------------------------------- 录音与打断

let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let chunks: BlobPart[] = [];
let lastUrl: string | null = null;
let audio: HTMLAudioElement | null = null;
let recordStartedAt = 0;
let stopRequestedAt = 0;

function releaseStream(): void {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
}

async function startRecording(): Promise<void> {
  if (recorder && recorder.state === 'recording') return;
  interruptPlayback(); // 抢话：先停旧声音再采集，避免录进自己的声音
  $('audio-err').textContent = '';
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    $('audio-err').textContent = `无法获取麦克风：${(error as Error).message}（预期：未授权时保留文字入口，不自动重录）`;
    releaseStream();
    return;
  }
  chunks = [];
  recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onstop = () => {
    releaseStream();
    const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' });
    chunks = [];
    if (blob.size === 0) {
      $('audio-meta').textContent = '空录音：不提交、不触发任何请求（AUD-01 预期）';
      return;
    }
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastUrl = URL.createObjectURL(blob);
    ($('play') as HTMLButtonElement).disabled = false;
    const seconds = ((performance.now() - recordStartedAt) / 1000).toFixed(1);
    $('audio-meta').textContent = `录音 ${seconds}s · ${(blob.size / 1024).toFixed(1)} KB（松手即停止采集）`;
  };
  recordStartedAt = performance.now();
  recorder.start();
  $('audio-meta').textContent = '录音中…松手结束';
}

function stopRecording(): void {
  if (recorder && recorder.state === 'recording') recorder.stop();
}

function playLast(): void {
  if (!lastUrl) return;
  interruptPlayback();
  audio = new Audio(lastUrl);
  audio.addEventListener('ended', () => {
    $('audio-meta').textContent = '播放结束';
    ($('interrupt') as HTMLButtonElement).disabled = true;
  });
  void audio.play();
  ($('interrupt') as HTMLButtonElement).disabled = false;
  $('audio-meta').textContent = '播放中…按「按住说话」或「打断」应立即停止';
}

function interruptPlayback(): void {
  if (!audio) return;
  const target = audio;
  audio = null;
  stopRequestedAt = performance.now();
  target.addEventListener(
    'pause',
    () => {
      const elapsed = performance.now() - stopRequestedAt;
      $('audio-meta').textContent = `已打断：从请求到暂停 ${elapsed.toFixed(1)} ms（不含系统音频缓冲，目标 ≤250ms）`;
    },
    { once: true },
  );
  target.pause();
  target.currentTime = 0;
  ($('interrupt') as HTMLButtonElement).disabled = true;
}

const recordButton = $('record') as HTMLButtonElement;
recordButton.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  void startRecording();
});
recordButton.addEventListener('pointerup', (event) => {
  event.preventDefault();
  stopRecording();
});
recordButton.addEventListener('pointerleave', () => stopRecording());
$('play').addEventListener('click', () => playLast());
$('interrupt').addEventListener('click', () => interruptPlayback());

// ---------------------------------------------------------------------- 启动

void refreshDisplays();
void refreshSources();
void refreshStats();
setInterval(() => void refreshStats(), 3000);
