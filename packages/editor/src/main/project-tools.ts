import { ipcMain } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite, listProjectFolder, projectPath, readProjectBytes } from '../mcp/project-files';

export function registerProjectTools(active: (sender: Electron.WebContents) => string | undefined): void {
  ipcMain.handle('assistant:project-file', async (event, request: {
    root: string; relative: string; deny: string[]; op: 'read' | 'readAsset' | 'list' | 'check' | 'write' | 'remove'; text?: string;
  }) => {
    const root = active(event.sender);
    if (!root || path.resolve(request.root) !== root || event.senderFrame !== event.sender.mainFrame) throw new Error('The project is no longer open.');
    const { relative, deny, op, text } = request;
    if (op === 'list') return listProjectFolder(root, relative, deny);
    const file = await projectPath(root, relative, deny);
    if (op === 'check') return;
    if (op === 'read' || op === 'readAsset') return readProjectBytes(file, (op === 'readAsset' ? 128 : 40) * 1024 * 1024);
    if (op === 'write' && typeof text === 'string' && text.length <= 350_000) return atomicWrite(file, text);
    if (op === 'remove') return rm(file);
    throw new Error('Invalid project file operation.');
  });
}
