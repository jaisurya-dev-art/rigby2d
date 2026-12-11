import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

// Files shipped with the editor and served from its own origin, so they work offline: Pyodide for
// Python scripting (/pyodide/) and MediaPipe Pose for video to skeleton (/mediapipe/). They are
// served during development and copied into the build.
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.zip': 'application/zip', '.json': 'application/json', '.task': 'application/octet-stream' };
const PYODIDE_DIR = path.resolve('node_modules/pyodide');
const MEDIAPIPE_DIR = path.resolve('node_modules/@mediapipe/tasks-vision/wasm');
// The pose model is not in the npm package: it is fetched once from MediaPipe's model store into the
// npm cache folder and checked against the copy the solver was tested with.
const POSE_MODEL = {
  url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  sha256: '4eaa5eb7a98365221087693fcc286334cf0858e2eb6e15b506aa4a7ecdcec4ad',
  file: path.resolve('node_modules/.cache/rigby-mocap/pose_landmarker_full.task'),
};
const ASSETS = {
  pyodide: Object.fromEntries(['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].map((f) => [f, path.join(PYODIDE_DIR, f)])),
  mediapipe: {
    'vision_wasm_internal.js': path.join(MEDIAPIPE_DIR, 'vision_wasm_internal.js'),
    'vision_wasm_internal.wasm': path.join(MEDIAPIPE_DIR, 'vision_wasm_internal.wasm'),
    'pose_landmarker_full.task': POSE_MODEL.file,
  },
};

async function poseModel() {
  if (!fs.existsSync(POSE_MODEL.file)) {
    const res = await fetch(POSE_MODEL.url);
    if (!res.ok) throw new Error(`Could not download the pose model (${res.status}): ${POSE_MODEL.url}`);
    fs.mkdirSync(path.dirname(POSE_MODEL.file), { recursive: true });
    fs.writeFileSync(POSE_MODEL.file, Buffer.from(await res.arrayBuffer()));
  }
  const hash = crypto.createHash('sha256').update(fs.readFileSync(POSE_MODEL.file)).digest('hex');
  if (hash !== POSE_MODEL.sha256) console.warn(`[rigby] The pose model differs from the tested one (${hash}). Delete ${POSE_MODEL.file} to fetch it again.`);
}

function bundledAssets() {
  return {
    name: 'rigby-bundled-assets',
    async buildStart() {
      await poseModel();
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/(pyodide|mediapipe)\/([^?]+)/.exec(req.url ?? '');
        const file = m && ASSETS[m[1]][m[2]];
        if (!file) return next();
        res.setHeader('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [dir, files] of Object.entries(ASSETS)) for (const [name, file] of Object.entries(files)) this.emitFile({ type: 'asset', fileName: `${dir}/${name}`, source: fs.readFileSync(file) });
    },
  };
}

// The demo projects: bundled into the browser editor, downloaded from the website by the desktop app
// (Tauri sets TAURI_ENV_PLATFORM for its builds), which then carries no character artwork.
const demoSources = path.resolve(process.env.TAURI_ENV_PLATFORM ? 'src/editor/demo-sources-remote.js' : 'src/editor/demo-sources-bundled.js');

// The version shown in Help ▸ About (package.json is the one source of the version).
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;

// Vite serves and bundles the editor UI; Tauri hosts it in a native window.
export default defineConfig({
  clearScreen: false,
  define: { __RIGBY_VERSION__: JSON.stringify(version) },
  resolve: { alias: { '@demo-sources': demoSources } },
  plugins: [bundledAssets()],
  worker: { format: 'es' },
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'es2021',
    outDir: 'dist',
    emptyOutDir: true,
    // The editor, the splash screen window, the detached panel windows (panel.html) and the
    // windowless render mode (render.html, Rigby2D --render).
    rollupOptions: { input: { main: 'index.html', splash: 'splash.html', panel: 'panel.html', render: 'render.html' } },
  },
});
