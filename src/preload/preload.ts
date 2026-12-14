/**
 * preload：渲染进程唯一的能力入口（contextIsolation + sandbox）。
 * 这里只做转发与类型约束，不含任何业务判断。
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type XiaomuApi } from '../shared/ipc.ts';
import type { HostStatus, LabStats } from '../shared/ipc.ts';

const api: XiaomuApi = {
  pet: {
    ready: () => ipcRenderer.send(IPC.petReady),
    onState: (callback) => {
      const listener = (_event: IpcRendererEvent, status: HostStatus) => callback(status);
      ipcRenderer.on(IPC.petState, listener);
      return () => ipcRenderer.removeListener(IPC.petState, listener);
    },
    setIgnoreMouse: (ignore) => ipcRenderer.send(IPC.petSetIgnoreMouse, ignore),
    drag: (payload) => ipcRenderer.send(IPC.petDrag, payload),
    hover: (entering) => ipcRenderer.send(IPC.petHover, entering),
    clicked: () => ipcRenderer.send(IPC.petClicked),
    speechEnded: (audioRef) => ipcRenderer.send(IPC.petSpeechEnded, audioRef),
  },
  voice: {
    submitClip: (data, mime) =>
      ipcRenderer.invoke(IPC.voiceSubmitClip, data, mime) as Promise<{
        ok: boolean;
        reason?: string;
        message?: string;
        text?: string;
      }>,
    getAudio: (audioRef) => ipcRenderer.invoke(IPC.voiceGetAudio, audioRef),
    stop: () => ipcRenderer.invoke(IPC.voiceStop) as Promise<HostStatus>,
  },
  memory: {
    list: () => ipcRenderer.invoke(IPC.memoryList),
    confirm: (input) => ipcRenderer.invoke(IPC.memoryConfirm, input) as Promise<{ ok: boolean; error?: string }>,
    reject: () => ipcRenderer.invoke(IPC.memoryReject) as Promise<void>,
    update: (input) => ipcRenderer.invoke(IPC.memoryUpdate, input) as Promise<{ ok: boolean; error?: string }>,
    remove: (id) => ipcRenderer.invoke(IPC.memoryRemove, id) as Promise<{ ok: boolean }>,
    clear: () => ipcRenderer.invoke(IPC.memoryClear) as Promise<{ ok: boolean; removed: number }>,
    setActive: (id, active) => ipcRenderer.invoke(IPC.memorySetActive, id, active) as Promise<{ ok: boolean }>,
    setEnabled: (enabled) => ipcRenderer.invoke(IPC.memorySetEnabled, enabled) as Promise<HostStatus>,
  },
  host: {
    getState: () => ipcRenderer.invoke(IPC.hostGetState) as Promise<HostStatus>,
    send: (command) => ipcRenderer.invoke(IPC.hostCommand, command),
    setMuted: (muted) => ipcRenderer.invoke(IPC.hostSetMuted, muted) as Promise<HostStatus>,
    setPaused: (paused) => ipcRenderer.invoke(IPC.hostSetPaused, paused) as Promise<HostStatus>,
    toggleAlwaysOnTop: () => ipcRenderer.invoke(IPC.hostToggleTop) as Promise<HostStatus>,
    setScale: (scale) => ipcRenderer.invoke(IPC.hostSetScale, scale) as Promise<HostStatus>,
    switchSkin: (skinId) => ipcRenderer.invoke(IPC.hostSwitchSkin, skinId) as Promise<HostStatus>,
    openBubble: () => ipcRenderer.invoke(IPC.hostOpenBubble) as Promise<void>,
    closeBubble: () => ipcRenderer.invoke(IPC.hostCloseBubble) as Promise<void>,
    recover: () => ipcRenderer.invoke(IPC.hostRecover) as Promise<HostStatus>,
    demo: () => ipcRenderer.invoke(IPC.hostDemo) as Promise<{ events: PetEventList }>,
    openLab: () => ipcRenderer.invoke(IPC.hostOpenLab) as Promise<void>,
    quit: () => ipcRenderer.send(IPC.hostQuit),
    onStatus: (callback) => {
      const listener = (_event: IpcRendererEvent, status: HostStatus) => callback(status);
      ipcRenderer.on(IPC.hostStatus, listener);
      return () => ipcRenderer.removeListener(IPC.hostStatus, listener);
    },
  },
  displays: {
    list: () => ipcRenderer.invoke(IPC.displayList),
  },
  chat: {
    send: (text) => ipcRenderer.invoke(IPC.chatSend, text) as Promise<{ ok: boolean; reason?: string }>,
    stop: () => ipcRenderer.invoke(IPC.chatStop) as Promise<void>,
    retry: () => ipcRenderer.invoke(IPC.chatRetry) as Promise<{ ok: boolean; reason?: string }>,
    newSession: () => ipcRenderer.invoke(IPC.chatNew) as Promise<void>,
    getModelConfig: () => ipcRenderer.invoke(IPC.modelGetConfig),
    setModelConfig: (config) =>
      ipcRenderer.invoke(IPC.modelSetConfig, config) as Promise<{ ok: boolean; error?: string }>,
    clearModelConfig: () => ipcRenderer.invoke(IPC.modelClearConfig) as Promise<{ ok: boolean }>,
    clearImage: () => ipcRenderer.invoke(IPC.chatClearImage) as Promise<HostStatus>,
  },
  capture: {
    open: () => ipcRenderer.invoke(IPC.captureOpen) as Promise<{ ok: boolean; error?: string }>,
    listSources: () => ipcRenderer.invoke(IPC.captureListSources),
    take: (sourceId) => ipcRenderer.invoke(IPC.captureTake, sourceId),
    confirm: (input) => ipcRenderer.invoke(IPC.captureConfirm, input) as Promise<HostStatus>,
    cancel: () => ipcRenderer.invoke(IPC.captureCancel) as Promise<void>,
  },
  settings: {
    setTokenBudget: (budget) => ipcRenderer.invoke(IPC.hostSetBudget, budget) as Promise<HostStatus>,
    setSpeechConfig: (input) => ipcRenderer.invoke(IPC.hostSetSpeechConfig, input) as Promise<HostStatus>,
    setPersonaStyle: (style) => ipcRenderer.invoke(IPC.hostSetPersonaStyle, style) as Promise<HostStatus>,
  },
  skin: {
    list: () => ipcRenderer.invoke(IPC.skinList),
    preview: (id) => ipcRenderer.invoke(IPC.skinPreview, id),
    importDialog: () =>
      ipcRenderer.invoke(IPC.skinImport) as Promise<{ ok: boolean; skinId?: string; error?: string }>,
    delete: (id) => ipcRenderer.invoke(IPC.skinDelete, id) as Promise<{ ok: boolean; error?: string }>,
  },
  lab: {
    listSources: () => ipcRenderer.invoke(IPC.labListSources),
    capture: (sourceId) => ipcRenderer.invoke(IPC.labCapture, sourceId),
    recordSent: () => ipcRenderer.invoke(IPC.labRecordSent) as Promise<LabStats>,
    recordCancelled: () => ipcRenderer.invoke(IPC.labRecordCancelled) as Promise<LabStats>,
    stats: () => ipcRenderer.invoke(IPC.labStats) as Promise<LabStats>,
  },
};

type PetEventList = Awaited<ReturnType<XiaomuApi['host']['send']>>;

contextBridge.exposeInMainWorld('xiaomu', api);
