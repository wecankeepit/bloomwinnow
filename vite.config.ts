import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The page, and the window a site opens to use a visitor's own subscriptions (run contract §17).
  build: { rollupOptions: { input: ['index.html', 'ask-for.html'] } },
})
