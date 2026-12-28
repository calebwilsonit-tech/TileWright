import { useEffect, useState } from 'react';
import { store, useApp } from '../app/store';
import { api } from '../project/api';

export function LocalModels() {
  const project = useApp(s => s.project);
  const [status, setStatus] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const invoke = (tool: string, input = {}) => {
    if (!project || project.dir !== store.state.project?.dir) throw new Error('Open a project first.');
    return api().assets.run(project.dir, tool, input, project.project.assistantDeny);
  };
  const refresh = async () => setStatus((await invoke('local_3d_status')).text);
  useEffect(() => {
    if (project) void refresh().catch(e => setMessage(String(e)));
    return api().assets.onProgress(setProgress);
  }, [project?.dir]);
  const run = async (tool: string, input = {}) => {
    setBusy(true);
    setMessage('');
    setProgress('Starting…');
    try {
      const done = await invoke(tool, input);
      setMessage(done.text);
      if (done.files.length && project?.dir === store.state.project?.dir) await store.loadMocapAssets();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
      setProgress('');
      await refresh();
    }
  };
  const installed = status.startsWith('Local 3D installed.');
  const partial = status.startsWith('Local 3D incomplete.');
  return <section style={{ display: 'grid', gap: 12 }}>
    <strong>Optional local 3D models</strong>
    <div style={{ whiteSpace: 'pre-line' }}>{status || 'Checking this computer…'}</div>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {!installed && <button className="primary" disabled={busy || !status} onClick={() => void run('install_local_3d')}>{partial ? 'Resume installation' : 'Review licences and install'}</button>}
      {(partial || installed) && <button disabled={busy} onClick={() => void run('uninstall_local_3d')}>Uninstall local models</button>}
      <button disabled={busy} onClick={() => void run('install_blender')}>Install Blender (390 MB)</button>
      <button onClick={() => void refresh()}>Refresh status</button>
      {(busy || status.includes('Running •')) && <button onClick={() => void (busy ? api().assets.cancel() : invoke('cancel_3d_job'))}>Cancel job</button>}
    </div>
    {busy && <div role="status"><progress /> {progress}</div>}
    {message && <div role="status" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message}</div>}
  </section>;
}
