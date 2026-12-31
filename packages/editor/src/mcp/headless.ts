import { realpath } from 'node:fs/promises';
import { fileKind, looksLikeText } from '../../../assistant/src/readers';
import { migrateProject } from '../../../runtime/src/project/migrate';
import { ProjectSchema, SceneSchema } from '../../../runtime/src/project/schema';
import { STYLE_GUIDE_FILE, formatStyleGuide, parseStyleGuide } from '../../../runtime/src/project/style-guide';
import { lookView, nodesView } from '../shared/scene3d-data';
import { listProjectFolder, projectPath, readProjectBytes } from './project-files';

export const HEADLESS_TOOLS = new Set([
  'project_overview', 'list_project_files', 'read_project_file', 'read_project_notes', 'read_style_guide', 'read_script', 'list_3d_nodes', 'get_3d_look',
]);

export async function openHeadless(directory: string) {
  const root = await realpath(directory);
  const bytes = async (rel: string, deny: readonly string[]) => readProjectBytes(await projectPath(root, rel, deny), 40 * 1024 * 1024);
  const decoder = new TextDecoder();
  const getProject = async () => {
    const migrated = migrateProject(JSON.parse(decoder.decode(await bytes('project.json', []))));
    if (!migrated.ok) throw new Error(migrated.error);
    return ProjectSchema.parse(migrated.value);
  };
  await getProject();
  return async (name: string, input: Record<string, unknown>): Promise<{ content: string }> => {
    const project = await getProject();
    const deny = project.assistantDeny ?? [];
    const read = async (rel: string) => decoder.decode(await bytes(rel, deny));
    switch (name) {
      case 'project_overview':
        return { content: JSON.stringify({ project: project.name, scenes: project.scenes, startScene: project.startScene, openScene: null, headless: true }) };
      case 'list_project_files': {
        const entries = await listProjectFolder(root, String(input.folder ?? ''), deny);
        return { content: entries.map((item) => item.dir ? `${item.name}/` : `${item.name} (${item.size} bytes)`).join('\n') || '(empty)' };
      }
      case 'read_project_notes':
        return { content: await read('project-notes.md').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return '(The project notes file is empty or does not exist yet.)';
          throw e;
        }) };
      case 'read_style_guide': {
        let raw: string;
        try {
          raw = await read(STYLE_GUIDE_FILE);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
            return { content: '(No project style guide exists yet. Use write_style_guide in live mode to create style-guide.json.)' };
          }
          throw e;
        }
        if (!raw.trim()) return { content: '(No project style guide exists yet.)' };
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(raw);
        } catch (e) {
          return { content: `style-guide.json is not valid JSON (${e instanceof Error ? e.message : String(e)}).` };
        }
        const checked = parseStyleGuide(parsedJson);
        if (!checked.ok) return { content: `style-guide.json has a format problem (${checked.error}).` };
        return { content: `${formatStyleGuide(checked.value)}\n\n\`\`\`json\n${JSON.stringify(checked.value, null, 2)}\n\`\`\`` };
      }
      case 'read_script': {
        const script = String(input.name);
        if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(script)) throw new Error('Enter a game behavior name as it appears in the Code workspace.');
        return { content: await read(`assets/scripts/${script}.script.ts`) };
      }
      case 'read_project_file': {
        const rel = String(input.path);
        const data = await bytes(rel, deny);
        if (fileKind(rel) !== 'text' && !looksLikeText(data)) return { content: `${rel} is binary (${data.byteLength} bytes). Open the editor for previews.` };
        const full = decoder.decode(data);
        const offset = Number(input.offset ?? 0);
        const text = full.slice(offset, offset + 40_000);
        return { content: text + (offset + text.length < full.length ? `\n... (more: ask again with offset ${offset + text.length})` : '') };
      }
      case 'get_3d_look':
      case 'list_3d_nodes': {
        const scene = SceneSchema.parse(JSON.parse(await read(project.startScene)));
        return { content: JSON.stringify(name === 'get_3d_look' ? lookView(scene.entities, scene.env3d) : nodesView(scene.entities, scene.name, input)) };
      }
      default:
        throw new Error('This tool needs the running editor. Start Tilewright with --enable-mcp and connect in live mode.');
    }
  };
}
