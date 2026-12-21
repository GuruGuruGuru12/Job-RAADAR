//! Proceso principal de Electron: ventana, base de datos, safeStorage y diálogos del sistema.

import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron';
import { join } from 'node:path';
import { Database } from '../core/db.ts';
import { APP_NAME, APP_VERSION } from '../core/version.ts';
import { errorMessage } from '../core/util.ts';
import { KeyVault, type SafeCrypto } from './secrets.ts';
import { AppService } from './service.ts';
import { registerIpc } from './ipc.ts';

let mainWindow: BrowserWindow | null = null;
let service: AppService | null = null;

app.setName(APP_NAME);

/**
 * Adaptador de safeStorage. En Linux, Electron puede caer al llavero «basic_text»
 * (clave fija compartida): en ese caso no se considera almacén seguro y las claves
 * se guardan con prefijo `plain:` para que la interfaz lo advierta.
 */
const secureCrypto: SafeCrypto = {
  isEncryptionAvailable(): boolean {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      const backend = (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend?.();
      return backend !== 'basic_text';
    } catch {
      return false;
    }
  },
  encryptString(plainText: string): Buffer {
    return safeStorage.encryptString(plainText);
  },
  decryptString(encrypted: Buffer): string {
    return safeStorage.decryptString(encrypted);
  },
};

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1024,
    minHeight: 660,
    show: false,
    title: `${APP_NAME} ${APP_VERSION}`,
    backgroundColor: '#0b151d',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  mainWindow = win;

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  // La interfaz no navega fuera del HTML local ni abre ventanas nuevas.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  void win.loadFile(join(__dirname, '../renderer/index.html'));
}

function bootstrap(): void {
  const dbPath = process.env.CL_JOB_RADAR_DB?.trim() || join(app.getPath('userData'), 'jobs.db');
  let db: Database;
  try {
    db = new Database(dbPath);
  } catch (e) {
    dialog.showErrorBox(
      'No se pudo abrir la base de datos',
      `Ruta: ${dbPath}\n\n${errorMessage(e)}\n\nSi el archivo está dañado, muévelo o renómbralo y vuelve a abrir la aplicación.`,
    );
    app.quit();
    return;
  }
  for (const notice of db.notices) console.warn(`[bd] ${notice}`);

  service = new AppService({
    dbPath,
    db,
    vault: new KeyVault(db, secureCrypto),
    pickOpenFile: async () => {
      const win = mainWindow;
      const options = {
        title: 'Elegir currículum',
        properties: ['openFile' as const],
        filters: [{ name: 'Currículum', extensions: ['docx', 'txt', 'md'] }],
      };
      const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
    },
    pickSaveFile: async (defaultName, ext) => {
      const win = mainWindow;
      const options = {
        title: 'Exportar CV adaptado',
        defaultPath: join(app.getPath('documents'), defaultName),
        filters:
          ext === 'docx'
            ? [{ name: 'Documento de Word', extensions: ['docx'] }]
            : [{ name: 'Texto plano', extensions: ['txt'] }],
      };
      const res = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
      return res.canceled || !res.filePath ? null : res.filePath;
    },
    openPath: async (filePath) => {
      await shell.openPath(filePath);
    },
  });

  registerIpc(service, () => mainWindow);
  createWindow();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    bootstrap();
    app.on('activate', () => {
      if (service && BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    service?.cancelScan();
    service?.db.close();
  });
}
