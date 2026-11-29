function createProductPhotoPreparer({ BrowserWindow }) {
  return async function prepareProductPhoto(data) {
    // Use the same decoder and white alpha composition for every supported image format.
    const window = new BrowserWindow({ show: false, skipTaskbar: true, width: 1, height: 1,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'product-images' } });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const close = () => { if (!window.isDestroyed()) window.destroy(); };
    const timeout = setTimeout(close, 5000);
    try {
      await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:"><body></body>'));
      return await window.webContents.executeJavaScript(`(async () => {
        const image = new Image(); image.src = ${JSON.stringify(data)}; await image.decode();
        if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invalid image');
        const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas'); canvas.width = Math.max(1,Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d'); context.fillStyle = '#ffffff'; context.fillRect(0,0,canvas.width,canvas.height); context.drawImage(image,0,0,canvas.width,canvas.height);
        return canvas.toDataURL('image/jpeg', .88);
      })()`);
    } catch { throw new Error('This photo could not be opened. Try another product image.'); }
    finally { clearTimeout(timeout); close(); }
  };
}
module.exports = { createProductPhotoPreparer };
