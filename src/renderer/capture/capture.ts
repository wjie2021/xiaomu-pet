/**
 * 看屏幕确认页（W-12 / VIS-01）：选择来源 → 预览 → 确认或取消。
 * 页面上不缓存任何图像：预览只持有当前一次的 data URL，取消即丢弃。
 */
import type { CapturePreview, CaptureSourceInfo } from '../../shared/ipc.ts';

const api = window.xiaomu;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let sources: CaptureSourceInfo[] = [];
let preview: CapturePreview | null = null;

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

async function pick(sourceId: string, item: HTMLElement): Promise<void> {
  document.querySelectorAll('.item.selected').forEach((node) => node.classList.remove('selected'));
  item.classList.add('selected');
  $('error').textContent = '';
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
  await api.capture.cancel();
  window.close();
});

void loadSources();
void loadDestination();
