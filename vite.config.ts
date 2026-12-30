import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/** Safari runs a worker's first file twice when another file of the worker imports it (src/harness/box-worker.ts). */
const lonelyEntry: Plugin = {
  name: 'lonely-entry',
  generateBundle(_, bundle) {
    const chunks = Object.values(bundle).flatMap((c) => (c.type === 'chunk' ? [c] : []))
    const entry = chunks.find((c) => c.isEntry)?.fileName
    const by = chunks.filter((c) => [...c.imports, ...c.dynamicImports].includes(entry!))
    if (by.length) this.error(`${by.length} files import the worker's first file, ${entry}`)
  },
}

const longPrograms: Plugin = {
  name: 'long-programs',
  transform(code, id) {
    if (!/@lifo-sh\/core\/dist\/index-[^/]+\.js$/.test(id)) return undefined
    const parts = code.split(/(?<=let rt = Be \+ |rt = Date\.now\(\) \+ )6e5\b/)
    if (parts.length !== 3) this.error('Lifo has changed: where it ends a program after ten minutes is no longer found')
    return { code: parts.join('36e5'), map: null }
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The page, and the window a site opens to use a visitor's own subscriptions (run contract §17), and the frame in which a coding harness works (§19).
  build: { rollupOptions: { input: ['index.html', 'ask-for.html', 'work-on.html'] } },
  // Named, because its file gets a header of its own (firebase.json).
  worker: {
    format: 'es',
    plugins: () => [lonelyEntry, longPrograms],
    rollupOptions: { output: { entryFileNames: 'assets/box-worker-[hash].js', manualChunks: (id) => (id.endsWith('/box-linux.ts') ? 'box-linux' : undefined), banner: '/*! Contains @lifo-sh/core 0.11.1, MIT License, by Sanket Sahu, https://github.com/lifo-sh/lifo */' } },
  },
})
