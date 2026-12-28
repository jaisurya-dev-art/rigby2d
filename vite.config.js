import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

// Files shipped with the editor and served from its own origin, so they work offline: Pyodide for
// Python scripting (/pyodide/) and MediaPipe Pose for video to skeleton (/mediapipe/). They are
// served during development and copied into the build.
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.zip': 'application/zip', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.task': 'application/octet-stream' };
const PYODIDE_DIR = path.resolve('node_modules/pyodide');
const MEDIAPIPE_DIR = path.resolve('node_modules/@mediapipe/tasks-vision');
// The pose model is not in the npm package: it is fetched once from MediaPipe's model store into the
// npm cache folder and checked against the copy the solver was tested with.
const POSE_MODEL = {
  // Tried in order. Both hold the same two networks: the files differ only in their zip timestamps.
  sources: ['1', 'latest'].map((version) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/${version}/pose_landmarker_full.task`),
  sha256: ['5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1', '4eaa5eb7a98365221087693fcc286334cf0858e2eb6e15b506aa4a7ecdcec4ad'],
  file: path.resolve('node_modules/.cache/rigby-mocap/pose_landmarker_full.task'),
};
const ASSETS = {
  pyodide: Object.fromEntries(['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].map((f) => [f, path.join(PYODIDE_DIR, f)])),
  mediapipe: {
    'vision_wasm_internal.js': path.join(MEDIAPIPE_DIR, 'wasm/vision_wasm_internal.js'),
    'vision_wasm_internal.wasm': path.join(MEDIAPIPE_DIR, 'wasm/vision_wasm_internal.wasm'),
    'pose_landmarker_full.task': POSE_MODEL.file,
    'LICENSE.txt': path.join(MEDIAPIPE_DIR, 'LICENSE'),
    'NOTICE.txt': path.join(MEDIAPIPE_DIR, 'NOTICE'),
  },
};

/** Throws unless `bytes` are the pose model the solver was tested with. */
export function checkPoseModel(bytes) {
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!POSE_MODEL.sha256.includes(hash)) throw new Error(`The pose model is not the tested one (sha256 ${hash}). If MediaPipe published a new model, test Motion from video with it, then update POSE_MODEL in vite.config.js.`);
}

/** The first tested copy of the pose model among `sources`; throws with every reason when none works. */
export async function fetchPoseModel(sources = POSE_MODEL.sources, get = fetch) {
  const problems = [];
  for (const url of sources) {
    try {
      const res = await get(url);
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      const bytes = Buffer.from(await res.arrayBuffer());
      checkPoseModel(bytes);
      return bytes;
    } catch (e) {
      problems.push(`${url}: ${e.message}`);
    }
  }
  throw new Error(`Could not get the pose model for Motion from video.\n${problems.join('\n')}`);
}

async function poseModel() {
  if (fs.existsSync(POSE_MODEL.file)) {
    try {
      return checkPoseModel(fs.readFileSync(POSE_MODEL.file));
    } catch {
      // A damaged or older copy in the cache: fetch it again.
    }
  }
  const bytes = await fetchPoseModel();
  fs.mkdirSync(path.dirname(POSE_MODEL.file), { recursive: true });
  fs.writeFileSync(POSE_MODEL.file, bytes);
}

/**
 * MediaPipe's code without its usage metrics. The library reports to Google every minute and has no
 * setting for it, so its only network sender is made to give up before it connects. Throws when the
 * code no longer looks as expected, so an update can never bring the metrics back unnoticed.
 */
export function withoutMetrics(code) {
  const sender = /async send\((\w+),(\w+),(\w+)\)\{/g;
  if (code.match(sender)?.length !== 1 || code.split('https://odml.pa.googleapis.com/v1/log').length !== 2) throw new Error('MediaPipe changed how it sends usage metrics: update withoutMetrics in vite.config.js.');
  return code.replace(sender, (head, request, done, failed) => `${head}return ${failed}?.(0);`).replace('https://odml.pa.googleapis.com/v1/log', '');
}

function bundledAssets() {
  return {
    name: 'rigby-bundled-assets',
    async buildStart() {
      await poseModel();
    },
    transform(code, id) {
      if (/@mediapipe[\\/]tasks-vision[\\/]vision_bundle\.mjs/.test(id)) return { code: withoutMetrics(code), map: null };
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
  // Served as it is, not pre-bundled, so the plugin above can take the metrics out in development too.
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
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
