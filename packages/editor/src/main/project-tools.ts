import { ipcMain } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { cleanEditablePath } from '@tilewright/assistant/src/path-rules';
import {
  atomicWrite,
  checkProjectVideoFile,
  containedProjectPath,
  listProjectFolder,
  projectPath,
  readProjectBytes,
  readProjectVideoBytes,
  sanitizeProjectFsError,
} from '../mcp/project-files';

export function registerProjectTools(active: (sender: Electron.WebContents) => string | undefined): void {
  const projectRoot = (event: Electron.IpcMainInvokeEvent, requested: string): string => {
    const root = active(event.sender);
    if (!root || path.resolve(requested) !== root || event.senderFrame !== event.sender.mainFrame) throw new Error('The project is no longer open.');
    return root;
  };
  ipcMain.handle('project:read-viewport-asset', async (event, root: string, relative: string) => {
    try {
      const file = await containedProjectPath(projectRoot(event, root), relative);
      return await readProjectBytes(file, 128 * 1024 * 1024);
    } catch (err) {
      throw sanitizeProjectFsError(err, relative);
    }
  });
  ipcMain.handle('assistant:project-file', async (event, request: {
    root: string; relative: string; deny: string[]; op: 'read' | 'readAsset' | 'checkVideo' | 'readVideo' | 'list' | 'check' | 'write' | 'remove'; text?: string;
  }) => {
    try {
      const root = projectRoot(event, request.root);
      const { relative, deny, op, text } = request;
      if (op === 'list') return await listProjectFolder(root, relative, deny);
      if (op === 'checkVideo') {
        const info = await checkProjectVideoFile(root, relative, deny);
        return { size: info.size, mime: info.mime };
      }
      if (op === 'readVideo') return await readProjectVideoBytes(root, relative, deny);
      const file = await projectPath(root, op === 'write' ? cleanEditablePath(relative) : relative, deny);
      if (op === 'check') return;
      if (op === 'read' || op === 'readAsset') return await readProjectBytes(file, (op === 'readAsset' ? 128 : 40) * 1024 * 1024);
      if (op === 'write' && typeof text === 'string' && text.length <= 350_000) return await atomicWrite(file, text);
      if (op === 'remove') return await rm(file);
      throw new Error('Invalid project file operation.');
    } catch (err) {
      throw sanitizeProjectFsError(err, request?.relative);
    }
  });
}
