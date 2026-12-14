/**
 * 看屏幕确认页（W-12 / VIS-01）：选择来源 → 预览 → 裁剪/整张 → 确认或取消。
 * 页面上不缓存任何图像：预览只持有当前一次的 data URL，取消即丢弃。
 */
import type { CapturePreview, CaptureSourceInfo } from '../../shared/ipc.ts';
import { selectionToImageRect, type Rect } from '../../core/pet/crop.ts';

const api = window.xiaomu;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let sources: CaptureSourceInfo[] = [];
let preview: CapturePreview | null = null;
let selection: Rect | null = null;
let dragging = false;
let dragStart = { x: 0, y: 0 };

function localTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN');
}

async function loadSources(): Promise<void> {
  const list = $('sources');
  list.innerHTML = '<div class="meta">枚举中…</div>';
  try {
    sources = await api.capture.listSources();
    list.innerHTML = '';
    const ordered = [...sources].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'screen' ? -1 : 1));
    for (const source of ordered) {
      const item = document.createElement('div');
      item.className = 'item';
      item.dataset.id = source.id;
      const thumb = document.createElement('img');
      thumb.src = source.thumbnail;
      thumb.alt = '';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${source.kind === 'screen' ? '屏幕' : '窗口'} · ${source.name}`;
      item.append(thumb, name);
      item.addEventListener('click', () => void pick(source.id, item));
      list.append(item);
    }
    $('sources-meta').textContent = `共 ${sources.length} 个来源（小沐自己的窗口已隐藏）`;
  } catch (error) {
    $('error').textContent = `枚举失败：${(error as Error).message}`;
  }
}

function resetSelection(): void {
  selection = null;
  const box = $('crop-box');
  box.hidden = true;
  box.style.left = '0px';
  box.style.top = '0px';
  box.style.width = '0px';
  box.style.height = '0px';
  ($('crop-confirm') as HTMLButtonElement).disabled = true;
  $('crop-hint').hidden = false;
  $('crop-hint').textContent = '在预览上拖动可只发送一块区域；不选择则发送整张。';
}

async function pick(sourceId: string, item: HTMLElement): Promise<void> {
  document.querySelectorAll('.item.selected').forEach((node) => node.classList.remove('selected'));
  item.classList.add('selected');
  $('error').textContent = '';
  resetSelection();
  try {
    preview = await api.capture.take(sourceId);
    const image = $('preview-img') as HTMLImageElement;
    image.src = preview.dataUrl;
    image.hidden = false;
    $('empty').hidden = true;
    $('preview-meta').innerHTML = `
      <span>来源：<b>${escapeHtml(preview.sourceLabel)}</b></span>
      <span>时间：<b>${localTime(preview.capturedAt)}</b></span>
      <span>尺寸：<b>${preview.width}×${preview.height}</b></span>`;
    ($('confirm') as HTMLButtonElement).disabled = false;
  } catch (error) {
    $('error').textContent = `截图失败：${(error as Error).message}`;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

async function loadDestination(): Promise<void> {
  const status = await api.host.getState();
  const chat = status.chat;
  $('destination').textContent = chat.isMock
    ? '将发送到：本地模拟服务（不会真实外发）'
    : `将发送到：${chat.baseUrl ?? '未配置'}（模型 ${chat.modelName ?? '未知'}）`;
}

function imagePoint(event: MouseEvent): { x: number; y: number } {
  const image = $('preview-img') as HTMLImageElement;
  const rect = image.getBoundingClientRect();
  return { x: event.clientX, y: event.clientY };
}

function selectionFromDrag(start: { x: number; y: number }, end: { x: number; y: number }): Rect | null {
  if (!preview) return null;
  const image = $('preview-img') as HTMLImageElement;
  const rect = image.getBoundingClientRect();
  return selectionToImageRect(start, end, {
    box: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    imageWidth: preview.width,
    imageHeight: preview.height,
  });
}

function drawSelection(start: { x: number; y: number }, end: { x: number; y: number }): void {
  const wrap = $('preview-wrap');
  const wrapRect = wrap.getBoundingClientRect();
  const box = $('crop-box');
  const left = Math.min(start.x, end.x) - wrapRect.left;
  const top = Math.min(start.y, end.y) - wrapRect.top;
  box.hidden = false;
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  box.style.width = `${Math.abs(end.x - start.x)}px`;
  box.style.height = `${Math.abs(end.y - start.y)}px`;
}

/** 把当前界面上的选择（原图像素）裁出来，返回 PNG data URL 与尺寸。 */
function cropToDataUrl(rect: Rect): { dataUrl: string; width: number; height: number } | null {
  const image = $('preview-img') as HTMLImageElement;
  const canvas = document.createElement('canvas');
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
  return { dataUrl: canvas.toDataURL('image/png'), width: rect.width, height: rect.height };
}

const wrap = $('preview-wrap');
wrap.addEventListener('mousedown', (event) => {
  if (!preview || event.button !== 0) return;
  dragging = true;
  dragStart = { x: event.clientX, y: event.clientY };
});
wrap.addEventListener('mousemove', (event) => {
  if (!dragging) return;
  drawSelection(dragStart, { x: event.clientX, y: event.clientY });
});
wrap.addEventListener('mouseup', (event) => {
  if (!dragging) return;
  dragging = false;
  const end = { x: event.clientX, y: event.clientY };
  const rect = selectionFromDrag(dragStart, end);
  selection = rect;
  const cropButton = $('crop-confirm') as HTMLButtonElement;
  if (rect) {
    cropButton.disabled = false;
    drawSelection(dragStart, end);
    $('crop-hint').textContent = `已选择 ${rect.width}×${rect.height}：可只发送这块区域，或发送整张。`;
  } else {
    resetSelection();
  }
});

$('crop-confirm').addEventListener('click', async () => {
  if (!preview || !selection) return;
  const cropped = cropToDataUrl(selection);
  if (!cropped) {
    $('error').textContent = '裁剪失败，请重试或发送整张';
    return;
  }
  try {
    await api.capture.confirm(cropped);
    window.close();
  } catch (error) {
    $('error').textContent = `确认失败：${(error as Error).message}`;
  }
});

$('confirm').addEventListener('click', async () => {
  if (!preview) return;
  try {
    await api.capture.confirm();
    window.close();
  } catch (error) {
    $('error').textContent = `确认失败：${(error as Error).message}`;
  }
});

$('cancel').addEventListener('click', async () => {
  preview = null;
  selection = null;
  await api.capture.cancel();
  window.close();
});

void loadSources();
void loadDestination();
