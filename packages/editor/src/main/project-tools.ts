import { ipcMain } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { cleanEditablePath } from '@tilewright/assistant/src/path-rules';
import { atomicWrite, checkProjectVideoFile, containedProjectPath, listProjectFolder, projectPath, readProjectBytes, readProjectVideoBytes } from '../mcp/project-files';

export function registerProjectTools(active: (sender: Electron.WebContents) => string | undefined): void {
  const projectRoot = (event: Electron.IpcMainInvokeEvent, requested: string): string => {
    const root = active(event.sender);
    if (!root || path.resolve(requested) !== root || event.senderFrame !== event.sender.mainFrame) throw new Error('The project is no longer open.');
    return root;
  };
  ipcMain.handle('project:read-viewport-asset', (event, root: string, relative: string) =>
    containedProjectPath(projectRoot(event, root), relative).then((file) => readProjectBytes(file, 128 * 1024 * 1024)),
  );
  ipcMain.handle('assistant:project-file', async (event, request: {
    root: string; relative: string; deny: string[]; op: 'read' | 'readAsset' | 'checkVideo' | 'readVideo' | 'list' | 'check' | 'write' | 'remove'; text?: string;
  }) => {
    const root = projectRoot(event, request.root);
    const { relative, deny, op, text } = request;
    if (op === 'list') return listProjectFolder(root, relative, deny);
    if (op === 'checkVideo') {
      const info = await checkProjectVideoFile(root, relative, deny);
      return { size: info.size, mime: info.mime };
    }
    if (op === 'readVideo') return readProjectVideoBytes(root, relative, deny);
    const file = await projectPath(root, op === 'write' ? cleanEditablePath(relative) : relative, deny);
    if (op === 'check') return;
    if (op === 'read' || op === 'readAsset') return readProjectBytes(file, (op === 'readAsset' ? 128 : 40) * 1024 * 1024);
    if (op === 'write' && typeof text === 'string' && text.length <= 350_000) return atomicWrite(file, text);
    if (op === 'remove') return rm(file);
    throw new Error('Invalid project file operation.');
  });
}
