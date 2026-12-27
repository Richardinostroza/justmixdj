// Puente seguro entre la página y el motor de audio para los audífonos
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jmNative', {
  v: 1,
  plataforma: process.platform,
  cueOpen: (o) => ipcRenderer.invoke('jmcue:open', o),
  cueClose: () => ipcRenderer.invoke('jmcue:close'),
  cueInfo: () => ipcRenderer.invoke('jmcue:info'),
  cueDevices: () => ipcRenderer.invoke('jmcue:devices'),
  // Crea un canal directo página → motor; la página lo recibe con un mensaje «jmCuePort»
  cuePort: () => {
    const { port1, port2 } = new MessageChannel();
    ipcRenderer.postMessage('jmcue:port', null, [port1]);
    window.postMessage({ jmCuePort: 1 }, '*', [port2]);
  }
});
