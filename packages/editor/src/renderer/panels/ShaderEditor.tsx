import { useEffect, useRef, useState } from 'react';
import { Mesh, OrthographicCamera, Scene, SphereGeometry, WebGLRenderer } from 'three';
import { createAdvancedMaterial3D, type Material3D } from '@tilewright/runtime';
import { ModalBackdrop } from '../components/ModalBackdrop';

type Sources = Pick<Material3D, 'customVertexShader' | 'customFragmentShader'>;

const MAX_SHADER_FILE_BYTES = 256 * 1024;

function compileAndRenderPreview(
  material: Material3D,
  sources: Sources,
  canvasEl: HTMLCanvasElement,
  rendererRef: React.MutableRefObject<WebGLRenderer | null>,
): string[] {
  const shader = createAdvancedMaterial3D({ ...material, ...sources });
  const sphere = new SphereGeometry(0.92, 32, 24);
  const scene = new Scene();
  scene.add(new Mesh(sphere, shader));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 3;
  const errors: string[] = [];
  try {
    if (rendererRef.current && rendererRef.current.domElement !== canvasEl) {
      rendererRef.current.dispose();
      rendererRef.current.forceContextLoss();
      rendererRef.current = null;
    }
    const view = (rendererRef.current ??= new WebGLRenderer({ canvas: canvasEl, preserveDrawingBuffer: true }));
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
  return errors;
}

/** Compile the pair with the runtime's Three.js prefixes, uniforms and default
 * sources. A broken draft must never replace the working viewport material. */
export function ShaderEditor({ material, apply }: { material: Material3D; apply(sources: Sources): void }) {
  const [vertex, setVertex] = useState(material.customVertexShader ?? '');
  const [fragment, setFragment] = useState(material.customFragmentShader ?? '');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [splitPct, setSplitPct] = useState(58);
  const inlineCanvas = useRef<HTMLCanvasElement>(null);
  const modalCanvas = useRef<HTMLCanvasElement>(null);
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

  const runPreview = (targetCanvas: HTMLCanvasElement | null): void => {
    if (!targetCanvas) return;
    const errors = compileAndRenderPreview(material, sources, targetCanvas, renderer);
    setError(errors.join('\n'));
    setReady(!errors.length);
  };

  useEffect(() => {
    const target = expanded ? modalCanvas.current : inlineCanvas.current;
    if (ready && target) {
      compileAndRenderPreview(material, sources, target, renderer);
    }
  }, [expanded]);

  const handleStageText = (stage: 'Vertex' | 'Fragment', value: string): void => {
    readToken.current[stage]++;
    (stage === 'Vertex' ? setVertex : setFragment)(value);
    setReady(false);
    setError('');
  };

  const handleStageFile = (stage: 'Vertex' | 'Fragment', file: File | undefined): void => {
    if (!file) return;
    if (file.size > MAX_SHADER_FILE_BYTES) {
      setReady(false);
      setError(`${stage} shader file exceeds the 256 KB limit.`);
      return;
    }
    const token = ++readToken.current[stage];
    void file.text().then(
      (text) => {
        if (mounted.current && readToken.current[stage] === token) {
          (stage === 'Vertex' ? setVertex : setFragment)(text);
          setReady(false);
          setError('');
        }
      },
      (err) => {
        if (mounted.current && readToken.current[stage] === token) setError(String(err));
      },
    );
  };

  const renderStageFields = (rows: number, idPrefix: string) =>
    (['Vertex', 'Fragment'] as const).map((stage) => (
      <div key={`${idPrefix}-${stage}`} className="shader-stage">
        <label>
          {stage} shader
          <textarea
            rows={rows}
            spellCheck={false}
            value={stage === 'Vertex' ? vertex : fragment}
            onChange={(e) => handleStageText(stage, e.target.value)}
          />
        </label>
        <input
          type="file"
          aria-label={'Load ' + stage + ' shader'}
          accept=".glsl,.vert,.frag,.vs,.fs,.txt"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            handleStageFile(stage, file);
          }}
        />
      </div>
    ));

  return (
    <div className="shader-editor" data-testid="shader-editor">
      <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <p className="hint" style={{ margin: 0 }}>
          Three.js GLSL (`uTime`, `uColor`, `uEmissive`, `uOpacity`).
        </p>
        <button
          type="button"
          className="small"
          data-testid="shader-expand"
          onClick={() => setExpanded(true)}
          title="Open resizable side-by-side GLSL shader editor"
        >
          Expand…
        </button>
      </div>
      {renderStageFields(5, 'inline')}
      <canvas ref={inlineCanvas} width={144} height={144} hidden={!ready} aria-label="Shader preview" />
      {error && <pre role="alert">{error}</pre>}
      <div className="row">
        <button type="button" onClick={() => runPreview(inlineCanvas.current)}>Preview GLSL</button>
        <button type="button" className="primary" disabled={!ready} onClick={() => apply(sources)}>
          Apply shader
        </button>
      </div>

      {expanded && (
        <ModalBackdrop dismiss={() => setExpanded(false)}>
          <div
            className="dialog shader-modal"
            role="dialog"
            aria-label="Custom GLSL Shader Editor"
            data-testid="shader-editor-modal"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Custom GLSL Shader Editor</h2>
              <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                <label className="field" style={{ gridTemplateColumns: 'auto 90px', gap: 6, margin: 0, fontSize: 12 }}>
                  <span>Split</span>
                  <input
                    type="range"
                    aria-label="Code and preview split"
                    data-testid="shader-split-range"
                    min={38}
                    max={72}
                    value={splitPct}
                    onChange={(e) => setSplitPct(Number(e.target.value))}
                  />
                </label>
                <button type="button" onClick={() => setExpanded(false)}>Close</button>
              </div>
            </div>
            <p className="hint" style={{ marginTop: 0 }}>
              Use Three.js GLSL with <code>uTime</code>, <code>uColor</code>, <code>uEmissive</code> and <code>uOpacity</code>. Leave a stage blank for its default.
            </p>
            <div className="shader-modal-split" style={{ gridTemplateColumns: `${splitPct}% minmax(220px, 1fr)` }}>
              <div className="shader-modal-code">{renderStageFields(9, 'modal')}</div>
              <div className="shader-modal-preview">
                <div className="shader-preview-box">
                  <canvas ref={modalCanvas} width={220} height={220} hidden={!ready} aria-label="Expanded shader preview" />
                  {!ready && (
                    <p className="hint" style={{ margin: 0, textAlign: 'center' }}>
                      Click <strong>Preview GLSL</strong> to compile and preview on the sphere.
                    </p>
                  )}
                </div>
                <div className="shader-diagnostics" data-testid="shader-diagnostics">
                  <strong>Compiler Diagnostics</strong>
                  {error ? (
                    <pre role="alert">{error}</pre>
                  ) : ready ? (
                    <p className="hint ok" role="status" style={{ margin: '4px 0 0' }}>
                      Compiled cleanly — ready to apply.
                    </p>
                  ) : (
                    <p className="hint" style={{ margin: '4px 0 0' }}>
                      Not compiled yet.
                    </p>
                  )}
                </div>
              </div>
            </div>
            <div className="row end" style={{ marginTop: 10 }}>
              <button type="button" data-testid="shader-modal-preview" onClick={() => runPreview(modalCanvas.current)}>
                Preview GLSL
              </button>
              <button
                type="button"
                className="primary"
                data-testid="shader-modal-apply"
                disabled={!ready}
                onClick={() => {
                  apply(sources);
                  setExpanded(false);
                }}
              >
                Apply shader
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}
    </div>
  );
}
