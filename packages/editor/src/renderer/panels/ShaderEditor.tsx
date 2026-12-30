import { useEffect, useRef, useState } from 'react';
import { Mesh, OrthographicCamera, Scene, SphereGeometry, WebGLRenderer } from 'three';
import { createAdvancedMaterial3D, type Material3D } from '@tilewright/runtime';

type Sources = Pick<Material3D, 'customVertexShader' | 'customFragmentShader'>;

const MAX_SHADER_FILE_BYTES = 256 * 1024;

/** Compile the pair with the runtime's Three.js prefixes, uniforms and default
 * sources. A broken draft must never replace the working viewport material. */
export function ShaderEditor({ material, apply }: { material: Material3D; apply(sources: Sources): void }) {
  const [vertex, setVertex] = useState(material.customVertexShader ?? '');
  const [fragment, setFragment] = useState(material.customFragmentShader ?? '');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<WebGLRenderer | null>(null);
  const readToken = useRef({ Vertex: 0, Fragment: 0 });
  const mounted = useRef(true);
  useEffect(() => {
    readToken.current.Vertex++;
    readToken.current.Fragment++;
    setVertex(material.customVertexShader ?? '');
    setFragment(material.customFragmentShader ?? '');
    setReady(false);
    setError('');
  }, [material.customVertexShader, material.customFragmentShader]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      renderer.current?.dispose();
      renderer.current?.forceContextLoss();
      renderer.current = null;
    };
  }, []);

  const sources = { customVertexShader: vertex.trim() || undefined, customFragmentShader: fragment.trim() || undefined };
  const preview = (): void => {
    const shader = createAdvancedMaterial3D({ ...material, ...sources });
    const sphere = new SphereGeometry(0.92, 32, 24);
    const scene = new Scene();
    scene.add(new Mesh(sphere, shader));
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 3;
    const errors: string[] = [];
    try {
      const view = renderer.current ??= new WebGLRenderer({ canvas: canvas.current!, preserveDrawingBuffer: true });
      view.debug.checkShaderErrors = true;
      view.debug.onShaderError = (gl, program, vs, fs) => {
        for (const [stage, source] of [['Vertex', vs], ['Fragment', fs]] as const) {
          if (!gl.getShaderParameter(source, gl.COMPILE_STATUS)) errors.push(stage + '\n' + gl.getShaderInfoLog(source));
        }
        errors.push(gl.getProgramInfoLog(program) || 'Shader link failed');
      };
      view.render(scene, camera);
    } catch (e) {
      errors.push(String(e));
    } finally {
      shader.dispose();
      sphere.dispose();
    }
    setError(errors.join('\n'));
    setReady(!errors.length);
  };
  return (
    <div className="shader-editor">
      <p className="hint">Use Three.js GLSL with uTime, uColor, uEmissive and uOpacity. Leave a stage blank for its default.</p>
      {(['Vertex', 'Fragment'] as const).map((stage) => {
        const change = (value: string): void => {
          (stage === 'Vertex' ? setVertex : setFragment)(value);
          setReady(false);
          setError('');
        };
        return (
          <div key={stage}>
            <label>{stage} shader
              <textarea rows={5} spellCheck={false} value={stage === 'Vertex' ? vertex : fragment} onChange={(e) => { readToken.current[stage]++; change(e.target.value); }} />
            </label>
            <input type="file" aria-label={'Load ' + stage + ' shader'} accept=".glsl,.vert,.frag,.vs,.fs,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > MAX_SHADER_FILE_BYTES) {
                  setReady(false);
                  setError(`${stage} shader file exceeds the 256 KB limit.`);
                  return;
                }
                const token = ++readToken.current[stage];
                void file.text().then(
                  (text) => {
                    if (mounted.current && readToken.current[stage] === token) change(text);
                  },
                  (err) => {
                    if (mounted.current && readToken.current[stage] === token) setError(String(err));
                  },
                );
              }} />
          </div>
        );
      })}
      <canvas ref={canvas} width={144} height={144} hidden={!ready} aria-label="Shader preview" />
      {error && <pre role="alert">{error}</pre>}
      <div className="row">
        <button onClick={preview}>Preview GLSL</button>
        <button className="primary" disabled={!ready} onClick={() => apply(sources)}>Apply shader</button>
      </div>
    </div>
  );
}
