import { contextBridge, ipcRenderer } from 'electron';
import type { Action, Dashboard, Settings } from './model';

contextBridge.exposeInMainWorld('dashboard', {
  state: (): Promise<Dashboard> => ipcRenderer.invoke('dashboard:state'),
  onChange: (listener: (state: Dashboard) => void) => {
    const receive = (_event: unknown, state: Dashboard) => listener(state);
    ipcRenderer.on('dashboard:change', receive);
    return () => ipcRenderer.removeListener('dashboard:change', receive);
  },
  login: () => ipcRenderer.invoke('dashboard:login'),
  show: () => ipcRenderer.invoke('dashboard:show'),
  start: (settings: Settings) => ipcRenderer.invoke('dashboard:start', settings),
  stop: () => ipcRenderer.invoke('dashboard:stop'),
  respond: (action: Action) => ipcRenderer.invoke('dashboard:respond', action),
  vacancy: (id: string) => ipcRenderer.invoke('dashboard:vacancy', id),
});
