const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

const userDataDir = process.env.EASYLAB_LABNOTE_USER_DATA_DIR?.trim()
if (userDataDir) { fs.mkdirSync(userDataDir, { recursive: true }); app.setPath('userData', userDataDir) }
const isDev = process.env.EASYLAB_LABNOTE_DEV === '1'
const openDevTools = process.env.EASYLAB_LABNOTE_OPEN_DEVTOOLS === '1'
function expandUserPath(value) {
  if (typeof value !== 'string') return value
  if (value === '~') return app.getPath('home')
  if (value.startsWith(`~${path.sep}`) || value.startsWith('~/')) return path.join(app.getPath('home'), value.slice(2))
  return value
}
function appRoot(...parts) { return isDev ? path.join(__dirname, '..', 'web', ...parts) : path.join(process.resourcesPath, 'web', ...parts) }
function createWindow() {
  const win = new BrowserWindow({ width: 1440, height: 960, minWidth: 980, minHeight: 680, title: 'Easylab Lab Notebook', backgroundColor: '#f6f7f5', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } })
  if (isDev) { win.loadURL(process.env.EASYLAB_LABNOTE_DEV_URL || 'http://127.0.0.1:5173'); if (openDevTools) win.webContents.openDevTools({ mode: 'detach' }) }
  else win.loadFile(appRoot('index.html'))
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' } })
  return win
}
app.whenReady().then(() => {
  ipcMain.handle('app:info', () => ({ name: app.getName(), version: app.getVersion(), platform: process.platform }))
  ipcMain.handle('dialog:select-directory', async (_event, options = {}) => {
    const result = await dialog.showOpenDialog({ title: options.title || 'Select folder', defaultPath: expandUserPath(options.defaultPath), properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : result.filePaths[0] || null
  })
  ipcMain.handle('fs:ensure-directories', async (_event, paths) => {
    try { for (const value of Object.values(paths || {})) if (typeof value === 'string' && value.trim()) fs.mkdirSync(expandUserPath(value), { recursive: true }); return { ok: true } }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) } }
  })
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
