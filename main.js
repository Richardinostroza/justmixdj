// Just Mix DJ — app de escritorio (Electron)
const { app, BrowserWindow, session, shell, Menu, net, powerSaveBlocker } = require('electron');

// La app carga la versión publicada (se actualiza sola); sin internet usa la copia incluida
const WEB = 'https://justmixdj.com/app.html';
const PROPIAS = ['https://justmixdj.com/', 'https://www.justmixdj.com/', 'https://richardinostroza.github.io/justmixdj/'];
const path = require('path');

// El audio puede sonar sin tener que hacer clic antes en la ventana
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const PERMITIDOS = ['midi', 'midiSysex', 'media', 'speaker-selection', 'fullscreen', 'clipboard-sanitized-write', 'fileSystem', 'storage-access'];

function crearSplash() {
  const s = new BrowserWindow({
    width: 520, height: 400, frame: false, transparent: true, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, center: true, show: true, backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  s.loadFile(path.join(__dirname, 'splash.html'));
  return s;
}

function crearVentana() {
  const splash = crearSplash();
  const t0 = Date.now();
  const win = new BrowserWindow({
    icon: path.join(__dirname, 'icon.png'),
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 680,
    title: 'Just Mix DJ',
    backgroundColor: '#0b0c0e',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  const local = () => win.loadFile(path.join(__dirname, 'app.html'));
  let fallback = false;
  win.webContents.on('did-fail-load', (e, code, desc, url, isMain) => { if (isMain && !fallback) { fallback = true; local(); } });
  if (net.isOnline()) win.loadURL(WEB, { extraHeaders: 'pragma: no-cache\n' }); else { fallback = true; local(); }
  win.once('ready-to-show', () => {
    // La pantalla de bienvenida se ve al menos 2 segundos
    setTimeout(() => { win.maximize(); win.show(); if (!splash.isDestroyed()) splash.close(); }, Math.max(0, 2000 - (Date.now() - t0)));
  });
  // Si la página falla o se cuelga, se vuelve a abrir sola en vez de cerrarse
  win.webContents.on('render-process-gone', () => { setTimeout(() => { if (!win.isDestroyed()) win.reload(); }, 500); });
  win.on('unresponsive', () => { setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 8000); });
  // Los enlaces externos se abren en el navegador, no dentro de la app
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:') && !PROPIAS.some(p => url.startsWith(p))) { e.preventDefault(); shell.openExternal(url); } });
}

function crearMenu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: 'Just Mix DJ', submenu: [{ role: 'about', label: 'Acerca de Just Mix DJ' }, { type: 'separator' }, { role: 'hide', label: 'Ocultar' }, { role: 'quit', label: 'Salir' }] }] : []),
    { label: 'Edición', submenu: [{ role: 'undo', label: 'Deshacer' }, { role: 'redo', label: 'Rehacer' }, { type: 'separator' }, { role: 'cut', label: 'Cortar' }, { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Pegar' }, { role: 'selectAll', label: 'Seleccionar todo' }] },
    { label: 'Ver', submenu: [{ role: 'togglefullscreen', label: 'Pantalla completa' }, { role: 'resetZoom', label: 'Tamaño real' }, { role: 'zoomIn', label: 'Ampliar' }, { role: 'zoomOut', label: 'Reducir' }, { type: 'separator' }, { role: 'reload', label: 'Recargar' }] },
    { label: 'Ventana', submenu: [{ role: 'minimize', label: 'Minimizar' }, ...(mac ? [] : [{ role: 'quit', label: 'Salir' }])] }
  ]));
}

app.setName('Just Mix DJ');
if (process.platform === 'darwin') app.setAboutPanelOptions({ applicationName: 'Just Mix DJ', copyright: '© Richard Inostroza' });

app.whenReady().then(() => {
  // Permite que la app use la consola MIDI sin preguntar cada vez
  session.defaultSession.setPermissionRequestHandler((wc, permiso, cb) => cb(PERMITIDOS.includes(permiso)));
  session.defaultSession.setPermissionCheckHandler((wc, permiso) => PERMITIDOS.includes(permiso));
  // La pantalla no se apaga ni entra en reposo mientras mezclas
  powerSaveBlocker.start('prevent-display-sleep');
  crearMenu();
  crearVentana();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) crearVentana(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
