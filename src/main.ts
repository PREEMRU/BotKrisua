import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { Store } from './store';
import { Runner } from './runner';
import { parseSettings } from './model';

let window: BrowserWindow | undefined;
let runner: Runner | undefined;
let closing = false;
let stopped = false;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    window?.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    const userData = app.getPath('userData');
    window = new BrowserWindow({
      title: 'BotKrisua',
      width: 1200, height: 870, minWidth: 740, minHeight: 610,
      backgroundColor: '#edf0e9', autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, 'preload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
      },
    });
    const mainWindow = window;
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', event => event.preventDefault());
    runner = new Runner(new Store(join(userData, 'local')), join(userData, 'hh-chromium'), () => {
      if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('dashboard:change', runner?.state());
      }
    });
    const instance = runner;
    const authorize = (event: IpcMainInvokeEvent) => {
      if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
        throw new Error('Недоступная операция.');
      }
    };
    ipcMain.handle('dashboard:state', event => { authorize(event); return instance.state(); });
    ipcMain.handle('dashboard:login', event => { authorize(event); return instance.login(); });
    ipcMain.handle('dashboard:show', event => { authorize(event); return instance.showBrowser(); });
    ipcMain.handle('dashboard:start', (event, settings: unknown) => {
      authorize(event);
      return instance.start(parseSettings(settings));
    });
    ipcMain.handle('dashboard:stop', event => { authorize(event); return instance.stop(); });
    ipcMain.handle('dashboard:respond', (event, action: unknown) => {
      authorize(event);
      if (action !== 'continue' && action !== 'skip' && action !== 'show') throw new Error('Неизвестное действие.');
      return instance.respond(action);
    });
    ipcMain.handle('dashboard:vacancy', (event, id: unknown) => {
      authorize(event);
      if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new Error('Некорректный ID вакансии.');
      return instance.showVacancy(id);
    });
    return mainWindow.loadFile(join(__dirname, '..', 'ui', 'index.html'));
  }).catch((error: unknown) => {
    console.error(error);
    app.exit(1);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (!runner || stopped) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void runner.shutdown().catch(console.error).finally(() => {
      stopped = true;
      app.quit();
    });
  });
}
