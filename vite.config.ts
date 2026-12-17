import react from '@vitejs/plugin-react'
import path from 'path'
import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'
import federation from '@originjs/vite-plugin-federation'
import { xriftDev } from '@xrift/sdk/vite'

export default defineConfig({
  plugins: [
    react(),
    // <Item itemId> をローカルでも本番と同じバンドルで動かすための中継（要 xrift login）
    xriftDev(),
    dts({
      insertTypesEntry: true,
    }),
    federation({
      name: 'xrift_xrift_world_southern_islet',
      filename: 'remoteEntry.js',
      exposes: {
        './World': './src/index.tsx',
      },
      shared: {
        react: {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        'react-dom': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        'react-dom/client': {
          singleton: true,
          import: false,
          generate: false,
        },
        'react/jsx-runtime': {
          singleton: true,
          import: false,
          generate: false,
        },
        three: {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        'three/addons/loaders/GLTFLoader.js': {
          singleton: true,
          import: false,
          generate: false,
        },
        'three/addons/loaders/DRACOLoader.js': {
          singleton: true,
          import: false,
          generate: false,
        },
        'three/addons/loaders/KTX2Loader.js': {
          singleton: true,
          import: false,
          generate: false,
        },
        '@react-three/fiber': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        '@react-three/rapier': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        '@react-three/drei': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        '@react-three/uikit': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        '@pmndrs/uikit': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
        '@xrift/world-components': {
          singleton: true,
          import: false,
          generate: false,
          requiredVersion: '*',
        },
      },
    }),
  ],
  build: {
    // Only the federated XRift world ships. The dev shell includes VR emulators.
    rollupOptions: { input: 'src/remote.ts' },
    target: 'esnext',
    minify: false,
    cssCodeSplit: false,
    assetsDir: '',
  },
  resolve: {
    alias: {
      '~': path.resolve(__dirname, './src'),
    },
  },
  define: {
    global: 'globalThis',
  },
})
