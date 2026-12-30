import { api } from './api';
import { store } from '../app/store';

export function assistantFiles(project = store.state.project) {
  if (!project) throw new Error('No project is open.');
  const request = { root: project.dir, deny: project.project.assistantDeny ?? [] };
  const use = <T>(op: 'read' | 'readAsset' | 'checkVideo' | 'readVideo' | 'list' | 'check' | 'write' | 'remove', relative: string, text?: string): Promise<T> =>
    api().assistant.projectFile<T>({ ...request, op, relative, text });
  return {
    list: (relative: string) => use<{ name: string; dir: boolean; size?: number }[]>('list', relative),
    readBinary: (relative: string) => use<Uint8Array>('read', relative),
    readAsset: (relative: string) => use<Uint8Array>('readAsset', relative),
    checkVideo: (relative: string) => use<{ size: number; mime: 'video/mp4' | 'video/webm' }>('checkVideo', relative),
    readVideo: (relative: string) => use<Uint8Array>('readVideo', relative),
    read: async (relative: string) => new TextDecoder().decode(await use<Uint8Array>('read', relative)),
    check: (relative: string) => use<void>('check', relative),
    write: (relative: string, text: string) => use<void>('write', relative, text),
    remove: (relative: string) => use<void>('remove', relative),
  };
}
