import { app, ipcMain, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { startBridge } from '../mcp/bridge';
import { instanceSessionFile, sessionDirectory } from '../mcp/session';
import type { BridgeCall } from '../shared/mcp';

export async function startEditorMcp(editor: WebContents): Promise<void> {
  const ready = (): boolean => !editor.isDestroyed() && listening;
  let listening = false;
  const pending = new Map<string, (result: unknown) => void>();
  const fromEditor = (event: Electron.IpcMainEvent): boolean =>
    !editor.isDestroyed() && event.sender === editor && event.senderFrame === editor.mainFrame;
  const onReady = (event: Electron.IpcMainEvent): void => {
    if (fromEditor(event)) listening = true;
  };
  const onResult = (event: Electron.IpcMainEvent, id: string, result: unknown): void => {
    if (fromEditor(event)) pending.get(id)?.(result);
  };
  const reset = (): void => {
    listening = false;
    for (const finish of pending.values()) finish({ isError: true, content: 'The editor closed or reloaded.' });
  };
  ipcMain.on('mcp:ready', onReady);
  ipcMain.on('mcp:result', onResult);
  editor.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) reset();
  });
  editor.on('render-process-gone', reset);
  // The stdio client uses the profile path supplied on the command line, which can differ from Electron's app-data path.
  const profileSwitch = '--user-data-dir=';
  const profile = [...process.argv].reverse().find((arg) => arg.startsWith(profileSwitch))?.slice(profileSwitch.length) ??
    app.commandLine.getSwitchValue('user-data-dir');
  const dir = profile ? path.resolve(profile, 'mcp') : sessionDirectory();
  const stop = await startBridge(instanceSessionFile(dir, process.pid), (request, signal) => {
    if (!ready()) {
      if (request.method === 'list') return Promise.resolve([]);
      throw new Error('Open a project in Tilewright before calling editor tools.');
    }
    return new Promise<unknown>((resolve, reject) => {
      const id = randomUUID();
      const cleanup = (): void => {
        pending.delete(id);
        signal.removeEventListener('abort', cancel);
      };
      const cancel = (): void => {
        cleanup();
        if (ready()) editor.send('mcp:cancel', id);
        reject(new Error('The MCP call ended before the editor replied.'));
      };
      pending.set(id, (result) => {
        cleanup();
        resolve(result);
      });
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      else editor.send('mcp:request', { id, request } satisfies BridgeCall);
    });
  });
  const close = (): void => {
    reset();
    ipcMain.off('mcp:ready', onReady);
    ipcMain.off('mcp:result', onResult);
    app.off('will-quit', close);
    editor.off('destroyed', close);
    try {
      stop();
    } catch (e) {
      console.error('Tilewright MCP shutdown failed:', e);
    }
  };
  if (editor.isDestroyed()) close();
  else {
    app.once('will-quit', close);
    editor.once('destroyed', close);
  }
}
