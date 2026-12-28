import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ root: 'web', plugins: [react()], build: { outDir: '../dist', emptyOutDir: true }, server: { port: 5173, proxy: Object.fromEntries(['/api', '/public', '/site', '/demo', '/developers'].map(p => [p, 'http://localhost:4000'])) } });
