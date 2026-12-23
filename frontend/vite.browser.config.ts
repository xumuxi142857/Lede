import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export default defineConfig(({mode})=>{
  const offline = mode === 'standalone';
  const output = resolve(offline ? '../build/web-local' : '../build/lede-web');
  const licenses = ['react','react-dom','lucide-react','pdfjs-dist','fflate',
    '@fontsource-variable/inter','@fontsource-variable/stix-two-text'].map(pkg =>
      pkg + '\n' + readFileSync(resolve('node_modules',pkg,'LICENSE'),'utf8')).join('\n\n');
  return {
  define: offline ? { 'import.meta.env.VITE_LEDE_SAMPLE': JSON.stringify('data:application/pdf;base64,' +
    readFileSync(resolve('../sample/source.pdf')).toString('base64')) } : {},
  root: 'browser',
  base: './',
  envDir: resolve('.'),
  plugins: [react(), {
    name: 'local-pdf-assets',
    writeBundle(_, bundle) {
      if (offline) {
        const js = Object.values(bundle).find(b => b.type==='chunk' && b.isEntry);
        const css = Object.values(bundle).find(b => b.fileName.endsWith('.css'));
        if (js?.type !== 'chunk' || css?.type !== 'asset') throw new Error('Missing standalone assets');
        const code = js.code.replace(/<\/script/gi, '<\\/script');
        const html = readFileSync(resolve('browser/index.html'),'utf8')
          .replace('<script type="module" src="../src/browser/main.tsx"></script>', () => '<script type="module">'+code+'</script>')
          .replace('</head>', () => '<style>'+css.source+'</style></head>')
          .replace('</body>', () => '<pre hidden id="licenses">'+licenses.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre></body>');
        writeFileSync(resolve(output,'index.html'),html);
        return;
      }
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        cpSync(resolve('node_modules/pdfjs-dist', dir), resolve(output, dir), { recursive: true });
      }
      copyFileSync(resolve('../sample/source.pdf'), resolve(output, 'sample.pdf'));
      writeFileSync(resolve(output, 'third-party.txt'),licenses);
      copyFileSync(resolve('../LICENSE'), resolve(output, 'LICENSE.txt'));
    },
  }],
  build: { target: ['es2022', 'safari17'], outDir: output, emptyOutDir: true,
    ...(offline ? { assetsInlineLimit: 3000000, cssCodeSplit:false, modulePreload:false,
      rollupOptions:{ output:{ inlineDynamicImports:true } } } : {}) },
  };
});
