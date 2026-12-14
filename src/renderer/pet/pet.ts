/**
 * 宠物窗口渲染进程：只画、只报告鼠标意图，不做任何决策。
 *
 * - 帧来自主进程快照（frameUrl + frameIndex），这里按需加载并绘制；
 * - 透明区域点击穿透：用像素 alpha 判断是否「点在宠物身上」；
 * - 拖动与单击只发意图给主进程，位置由宿主统一钳制与持久化。
 */
import type { HostStatus } from '../../shared/ipc.ts';
import { isOpaqueAt, type PixelSource } from '../../core/pet/hit-test.ts';

const api = window.xiaomu;
const canvas = document.getElementById('pet') as HTMLCanvasElement;
const ctx = canvas.getContext('2d');
if (!ctx) throw new Error('canvas 2d context unavailable');

const offscreen = document.createElement('canvas');
const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
const imageCache = new Map<string, HTMLImageElement>();

let alphaMap: PixelSource | null = null;
let ignoringMouse = true;
let currentKey = '';
let drag: { active: boolean; moved: boolean; startX: number; startY: number } | null = null;
let playing: { audioRef: string; audio: HTMLAudioElement } | null = null;

function notifyIgnore(ignore: boolean): void {
  if (ignoringMouse === ignore) return;
  ignoringMouse = ignore;
  api.pet.setIgnoreMouse(ignore);
  document.body.style.cursor = ignore ? 'default' : 'grab';
}

function clientToPixel(event: MouseEvent): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / Math.max(1, rect.width);
  const scaleY = canvas.height / Math.max(1, rect.height);
  return {
    x: Math.floor((event.clientX - rect.left) * scaleX),
    y: Math.floor((event.clientY - rect.top) * scaleY),
  };
}

function hitTest(event: MouseEvent): boolean {
  if (!alphaMap) return false;
  const point = clientToPixel(event);
  return isOpaqueAt(alphaMap, point.x, point.y);
}

function drawFrame(url: string, width: number, height: number, frameIndex: number): void {
  const key = `${url}#${frameIndex}`;
  if (key === currentKey) return;
  currentKey = key;

  const cached = imageCache.get(url);
  if (cached && cached.complete) {
    paint(cached, width, height);
    return;
  }
  const image = cached ?? new Image();
  if (!cached) {
    imageCache.set(url, image);
    image.onload = () => {
      if (currentKey === key) paint(image, width, height);
    };
    image.onerror = () => console.warn(`[pet] 帧加载失败：${url}`);
    image.src = url;
  }
}

function paint(image: HTMLImageElement, width: number, height: number): void {
  canvas.width = width;
  canvas.height = height;
  ctx!.clearRect(0, 0, width, height);
  ctx!.drawImage(image, 0, 0, width, height);

  offscreen.width = width;
  offscreen.height = height;
  offCtx!.clearRect(0, 0, width, height);
  offCtx!.drawImage(image, 0, 0, width, height);
  const data = offCtx!.getImageData(0, 0, width, height);
  alphaMap = { pixels: data.data, width, height };
  api.pet.ready();
}

api.pet.onState((status: HostStatus) => {
  const frame = status.snapshot.frame;
  if (!frame || !status.frameUrl) {
    ctx!.clearRect(0, 0, canvas.width, canvas.height);
    alphaMap = null;
  } else {
    drawFrame(status.frameUrl, frame.width, frame.height, frame.frameIndex);
  }
  handleSpeaking(status);
});

// ------------------------------------------------------------ 播报音频（表现层）

function stopAudio(): void {
  if (!playing) return;
  const { audio } = playing;
  playing = null;
  try {
    audio.pause();
    audio.src = '';
  } catch {
    /* 设备已断开时忽略 */
  }
}

async function playAudio(audioRef: string): Promise<void> {
  const payload = await api.voice.getAudio(audioRef);
  if (!payload) {
    // 音频已被释放（例如刚被停止）：直接回报结束，让宿主推进队列。
    api.pet.speechEnded(audioRef);
    return;
  }
  const audio = new Audio(payload.dataUrl);
  playing = { audioRef, audio };
  const finish = (): void => {
    if (playing?.audioRef === audioRef) playing = null;
    api.pet.speechEnded(audioRef);
  };
  audio.addEventListener('ended', finish, { once: true });
  audio.addEventListener('error', finish, { once: true });
  try {
    await audio.play();
  } catch {
    // 没有音频设备（服务器/静音环境）：稍后回报结束，避免播报队列卡住。
    setTimeout(finish, 300);
  }
}

function handleSpeaking(status: HostStatus): void {
  const audioRef = status.snapshot.speaking?.audioRef ?? null;
  if (!audioRef) {
    stopAudio();
    return;
  }
  if (playing?.audioRef === audioRef) return;
  stopAudio();
  void playAudio(audioRef);
}

let hovered = false;
window.addEventListener('mousemove', (event) => {
  if (drag) return;
  const overPet = hitTest(event);
  notifyIgnore(!overPet);
  if (overPet !== hovered) {
    hovered = overPet;
    api.pet.hover(overPet);
  }
});

window.addEventListener('mouseleave', () => {
  if (hovered) {
    hovered = false;
    api.pet.hover(false);
  }
  if (!drag) notifyIgnore(true);
});

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || !hitTest(event)) return;
  drag = { active: true, moved: false, startX: event.screenX, startY: event.screenY };
  api.pet.drag({ phase: 'start', screenX: event.screenX, screenY: event.screenY });
  document.body.style.cursor = 'grabbing';
});

window.addEventListener('mousemove', (event) => {
  if (!drag) return;
  if (Math.abs(event.screenX - drag.startX) + Math.abs(event.screenY - drag.startY) > 3) drag.moved = true;
  api.pet.drag({ phase: 'move', screenX: event.screenX, screenY: event.screenY });
});

window.addEventListener('mouseup', (event) => {
  if (!drag) return;
  api.pet.drag({ phase: 'end', screenX: event.screenX, screenY: event.screenY });
  const wasClick = !drag.moved;
  drag = null;
  document.body.style.cursor = 'grab';
  if (wasClick) api.pet.clicked();
});

// 初始进入穿透态；鼠标移到宠物身上时再切回来（Electron 的 forward 模式保证能收到移动事件）。
notifyIgnore(true);
