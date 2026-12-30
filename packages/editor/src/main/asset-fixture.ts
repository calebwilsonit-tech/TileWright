import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolkitOptions } from '@tilewright/asset-tools';

/** Unpackaged Playwright only. No executable, weights, network, or automated licence acceptance. */
export function assetFixture(home: string): Pick<ToolkitOptions, 'local' | 'run'> {
  const model = async (file: string) => {
    const scene = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }));
    const padded = Buffer.alloc(Math.ceil(scene.length / 4) * 4, 32);
    scene.copy(padded);
    const header = Buffer.alloc(20);
    header.write('glTF');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(20 + padded.length, 8);
    header.writeUInt32LE(padded.length, 12);
    header.write('JSON', 16);
    await fs.writeFile(file, Buffer.concat([header, padded]));
  };
  return {
    local: {
      home,
      hardware: async () => ({ supported: true, gpu: 8, ram: 32, disk: 100 }),
      worker: async ([script, job, file], opts) => {
        if (script === 'install.py') {
          const partial = path.join(home, 'fixture-download-partial');
          // The first download waits for the test to cancel it, regardless of how quickly the runner renders the button.
          if (!(await fs.stat(partial).then(() => true, () => false))) {
            const signal = opts.signal;
            if (!signal) throw new Error('The fixture download must be cancellable.');
            await fs.writeFile(partial, 'fixture');
            signal.throwIfAborted();
            opts.onProgress?.('Test download 50%');
            await once(signal, 'abort');
            signal.throwIfAborted();
          }
          for (const file of ['venv/bin/python', 'ComfyUI/main.py']) {
            await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true });
            await fs.writeFile(path.join(home, file), 'fixture');
          }
          await fs.rm(partial);
        } else if (script === 'person.py') {
          // the three goes of a generated person: forms, paint, check
          const { out } = JSON.parse(await fs.readFile(file!, 'utf8')) as { out: string };
          opts.onProgress?.('Test person: ' + job);
          if (job === 'forms') {
            await fs.mkdir(path.join(out, 'body'), { recursive: true });
            await fs.writeFile(path.join(out, 'body/job.json'), '{}');
          }
          if (job === 'check') {
            await fs.writeFile(path.join(out, 'facts.json'), JSON.stringify({ triangles: 1000, bones: 55, shapes: 52, clips: ['idle', 'walk', 'run'], mouthPoses: 710, mouthPokes: 0, wrong: [], face: { jawWidth: 1.04 } }));
          }
        } else await model(JSON.parse(await fs.readFile(job!, 'utf8')).out);
      },
    },
    run: async ({ kind, job }) => {
      if (kind === 'tw_generate' || kind === 'tw_foliage') await model(String(job.glb));
      else if (kind === 'tw_person') {
        if (job.step === 'thin') await fs.access(String(job.part));
        else await model(String(job.glb));
        if (job.step === 'reshape') return { report: { mouthPoses: 710, mouthPokes: 0 }, log: '' };
      }
      else if (kind === 'slim_blender') {
        await fs.access(String(job.model));
        const budget = Number(job.triangles ?? 4000);
        const lods = await Promise.all((job.lods as number[]).map(async (ratio, i) => {
          await model(path.join(String(job.out), String(job.name) + '-lod' + i + '.glb'));
          return { triangles: Math.round(ratio * budget) };
        }));
        return { report: { before: budget * 2, budget, lods }, log: '' };
      } else throw new Error('Unexpected fixture job');
      return { report: {}, log: '' };
    },
  };
}
