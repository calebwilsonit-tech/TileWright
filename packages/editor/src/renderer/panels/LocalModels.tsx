import { baseBodyProblem } from '@tilewright/asset-tools/base-body';
import { ASSET_KINDS } from '@tilewright/asset-tools/specs';
import { useEffect, useState } from 'react';
import { store, useApp } from '../app/store';
import { api } from '../project/api';

export function LocalModels() {
  const project = useApp(s => s.project);
  const models = useApp(s => s.models3d);
  const [method, setMethod] = useState('code');
  const [kind, setKind] = useState('character');
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [drawing, setDrawing] = useState('');
  const [sheet, setSheet] = useState('');
  const [prompt, setPrompt] = useState('');
  const [baseBody, setBaseBody] = useState(false);
  const [preset, setPreset] = useState('');
  const [budget, setBudget] = useState('');
  const [tiers, setTiers] = useState(true);
  const [status, setStatus] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const invoke = (tool: string, input = {}) => {
    if (!project || project.dir !== store.state.project?.dir) throw new Error('Open a project first.');
    return api().assets.run(project.dir, tool, input, project.project.assistantDeny);
  };
  const running = status.includes('Running •');
  const occupied = busy || running;
  const refresh = async () => {
    try {
      const next = (await invoke('local_3d_status')).text;
      if (project?.dir !== store.state.project?.dir) return;
      setStatus(next);
      if (running && !next.includes('Running •')) await store.loadMocapAssets();
    } catch (error) {
      setMessage(String(error));
    }
  };
  useEffect(() => {
    if (project) void refresh();
    return api().assets.onProgress(setProgress);
  }, [project?.dir]);
  useEffect(() => {
    if (!project || busy || !running) return;
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [project?.dir, busy, running]);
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
  const written = method === 'code' && kind === 'character' && !!sheet.trim();
  // what is made to put clothes on: in words alone, so a drawing given for something else stays out of it
  const base = baseBody && method === 'local' && kind === 'character';
  const problem = base && prompt.trim() ? baseBodyProblem({ kind, method, prompt }) : undefined;
  const make = () => {
    try {
      const shared = { name, kind, use: preset || undefined, triangles: budget ? Number(budget) : undefined, lods: tiers ? [1, 0.4, 0.12] : [1] };
      if (method === 'reduce') void run('reduce_model', { ...shared, model });
      else void run('generate_asset', { ...shared, method, sheet: written ? JSON.parse(sheet) : undefined, prompt: prompt || undefined, drawing: (!base && drawing) || undefined, base: base || undefined });
    } catch {
      setMessage('The character sheet needs valid JSON.');
    }
  };
  const installed = status.startsWith('Local 3D installed.');
  const partial = status.startsWith('Local 3D incomplete.');
  return <section style={{ display: 'grid', gap: 12 }}>
    <strong>Create a model or reduce an existing one</strong>
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <label>Method <select value={method} onChange={e => setMethod(e.target.value)}>
        <option value="code">Code</option><option value="local">Local models</option><option value="reduce">Reduce triangles</option>
      </select></label>
      <label>Asset type <select value={kind} onChange={e => setKind(e.target.value)}>
        {ASSET_KINDS.map(k => <option key={k}>{k}</option>)}
      </select></label>
      <label>New file name <input value={name} onChange={e => setName(e.target.value)} placeholder="forest-keeper" />.glb</label>
    </div>
    {method === 'reduce' ? <label>Source model <select value={model} onChange={e => setModel(e.target.value)}>
      <option value="">Choose a model…</option>{models.filter(m => /\.glb$/i.test(m)).map(m => <option key={m}>{m}</option>)}
    </select></label> : <>
      {method === 'code' && <div>Code uses human, elf, goblin, alien or orc presets and outfit colours, procedural trees and shrubs (vegetation), or turned props (vase, bottle, pot, planter). A drawing supplies colours and proportions. Local supports free-form prompts and all asset types.</div>}
      {method === 'local' && !installed && <div>Install the optional models below or select Code.</div>}
      {method === 'local' && kind === 'character' && <>
        <div>Makes a person with a generated face, hair and body, ready to walk and talk. {base ? 'Say only who it is: age, build, skin, face and hair.' : 'Say who it is, then “wearing” and the clothes.'} Leave the budget on Automatic to keep the face sliders in the Inspector.</div>
        <div>Build: soft, heavy, lean, athletic, muscular, very muscular. Skin: freckles, moles, scars or tattoos, with a place if you like (“a scar on his left shoulder”), wrinkled, leathery, rough, scaly, warty, spotted, mottled, striped.</div>
        <label><input type="checkbox" checked={baseBody} onChange={e => setBaseBody(e.target.checked)} /> Base body: an adult in plain underwear, or a smooth creature, to put clothes on later</label>
      </>}
      {method === 'code' && kind === 'character' && <details>
        <summary>Use a custom drawn character sheet</summary>
        <textarea aria-label="Character sheet JSON" style={{ width: '100%' }} rows={5} value={sheet} onChange={e => setSheet(e.target.value)} placeholder="Paste a character_guide sheet with a body. The sheet takes precedence over the description." />
      </details>}
      <textarea disabled={written} aria-label="Description" value={prompt} onChange={e => setPrompt(e.target.value)} placeholder={base ? 'a muscular 40 year old man with short grey hair, freckles and a scar on his left shoulder' : 'Describe the model, or leave blank to use just the drawing'} />
      {problem && <div role="alert">{problem}</div>}
      <label>Project drawing <input disabled={base} style={{ width: '55%' }} value={drawing} onChange={e => setDrawing(e.target.value)} placeholder="art/sketch.png" /> {base ? 'Not used: a base body is made from words only.' : 'With text, sets the style.'}</label>
    </>}
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <label>Budget <select value={preset} onChange={e => setPreset(e.target.value)}>
        <option value="">Automatic</option><option value="hero">Hero</option><option value="normal">Normal</option><option value="background">Background</option>
      </select></label>
      <label>Triangle target <input style={{ width: 105 }} type="number" min={100} value={budget} placeholder="Override" onChange={e => setBudget(e.target.value)} /></label>
      <label><input type="checkbox" checked={tiers} onChange={e => setTiers(e.target.checked)} /> Bake LODs (40%, 12%)</label>
    </div>
    <button className="primary" disabled={occupied || !name || (method === 'reduce' ? !model : base ? !prompt.trim() || !!problem : (!prompt && !drawing && !written)) || (method === 'local' && !installed)}
      onClick={make}>{method === 'reduce' ? 'Reduce into a new file' : 'Generate model'}</button>
    <strong>Optional local 3D models</strong>
    <div style={{ whiteSpace: 'pre-line' }}>{status || 'Checking this computer…'}</div>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {!installed && <button className="primary" disabled={occupied || !status} onClick={() => void run('install_local_3d')}>{partial ? 'Resume installation' : 'Review licences and install'}</button>}
      {(partial || installed) && <button disabled={occupied} onClick={() => void run('uninstall_local_3d')}>Uninstall local models</button>}
      {!status.includes('Blender ready.') && <button disabled={occupied} onClick={() => void run('install_blender')}>Install Blender (390 MB)</button>}
      <button onClick={() => void refresh()}>Refresh status</button>
      {occupied && <button onClick={() => void (busy ? api().assets.cancel() : invoke('cancel_3d_job'))}>Cancel job</button>}
    </div>
    {occupied && <div role="status"><progress /> {progress}</div>}
    {message && <div role="status" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message}</div>}
  </section>;
}
