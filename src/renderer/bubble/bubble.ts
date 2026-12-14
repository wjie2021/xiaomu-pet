/**
 * 对话面板（W-08 骨架）：显示宿主状态、外观切换、暂停/静音/缩放/找回主屏，并触发 A02 试演。
 * 真正的对话编排在 W-07 / W-09 接入，这里刻意不提供假的聊天回答。
 */
import type { HostStatus } from '../../shared/ipc.ts';

const api = window.xiaomu;
let status: HostStatus | null = null;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const chips = {
  paused: $('chip-paused'),
  muted: $('chip-muted'),
  top: $('chip-top'),
};
const messages = $('messages');
const empty = $('empty');
const meta = $('meta');

function render(next: HostStatus): void {
  status = next;
  const { settings, snapshot, capabilities } = next;
  chips.paused.classList.toggle('on', settings.paused);
  chips.muted.classList.toggle('on', settings.muted);
  chips.top.classList.toggle('on', settings.alwaysOnTop);

  if (snapshot.bubble) {
    empty.style.display = 'none';
    messages.innerHTML = '';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = settings.paused ? '小沐 · 已暂停（迟到结果不会展示）' : '小沐';
    const body = document.createElement('div');
    body.textContent = snapshot.bubble.text;
    bubble.append(who, body);
    messages.append(bubble);
  }

  meta.textContent = [
    `外观 ${capabilities.skinId}`,
    `动作 ${capabilities.actions.join('/')}`,
    `缩放 ${settings.scale}×`,
    `状态 ${snapshot.state}`,
    next.shortcutOk ? '快捷键 Ctrl+Alt+X' : '快捷键冲突，请重设',
    next.recovered ? '位置已自动找回' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

api.host.onStatus(render);
void api.host.getState().then(render);

$('close').addEventListener('click', () => void api.host.closeBubble());
$('toggle-muted').addEventListener('click', () => void api.host.setMuted(!status?.settings.muted));
$('toggle-paused').addEventListener('click', () => void api.host.setPaused(!status?.settings.paused));
$('toggle-top').addEventListener('click', () => void api.host.toggleAlwaysOnTop());
$('scale-down').addEventListener('click', () => {
  const scale = status?.settings.scale ?? 1;
  void api.host.setScale(Math.max(0.5, Math.round((scale - 0.25) * 100) / 100));
});
$('scale-up').addEventListener('click', () => {
  const scale = status?.settings.scale ?? 1;
  void api.host.setScale(Math.min(2, Math.round((scale + 0.25) * 100) / 100));
});
$('switch-skin').addEventListener('click', () => {
  if (!status) return;
  const next = status.skins.find((skinId) => skinId !== status!.snapshot.skinId);
  if (next) void api.host.switchSkin(next);
});
$('recover').addEventListener('click', () => void api.host.recover());
$('open-lab').addEventListener('click', () => void api.host.openLab());
$('demo').addEventListener('click', async () => {
  empty.style.display = 'none';
  const { events } = await api.host.demo();
  const failures = events.filter((event) => event.type === 'failed');
  const line = document.createElement('div');
  line.className = 'meta';
  line.textContent = `试演完成：${events.length} 个事件${
    failures.length > 0
      ? `，降级 ${failures.map((event) => (event.type === 'failed' ? event.code : '')).join('/')}`
      : '，无降级'
  }（当前外观可能不支持某些动作，属预期）`;
  messages.append(line);
});
