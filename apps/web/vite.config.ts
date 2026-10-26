import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const api = process.env.VITE_API_PROXY ?? 'http://localhost:4000';

/**
 * Split hosting only (VITE_API_ORIGIN set, e.g. on Vercel): bakes a Content Security Policy
 * into index.html that allows the realtime connection to the API host and nothing else.
 * Behind Nginx the same policy comes from a response header instead.
 */
function splitHostingCsp(apiOrigin: string | undefined): Plugin {
  return {
    name: 'askbox-split-hosting-csp',
    apply: 'build',
    transformIndexHtml(html) {
      if (!apiOrigin) return html;
      const u = new URL(apiOrigin);
      const ws = `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
      const csp = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        `connect-src 'self' ${u.origin} ${ws}`,
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join('; ');
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
      );
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    splitHostingCsp(loadEnv(mode, process.cwd(), 'VITE_').VITE_API_ORIGIN || undefined),
  ],
  server: {
    port: 5173,
    host: true,
    // Same-origin in dev too: the API and WebSocket are proxied, so no CORS is needed.
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/socket.io': { target: api, ws: true, changeOrigin: false },
    },
  },
  build: {
    target: 'es2020',
    manifest: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom'],
          vendor: ['@tanstack/react-query', 'socket.io-client', 'wouter'],
        },
      },
    },
  },
}));
