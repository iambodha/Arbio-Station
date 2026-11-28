import { defineConfig, mergeConfig } from 'vite';
import browserConfig from './apps/web/vite.config.ts';

export default mergeConfig(browserConfig, defineConfig({
  server: {port:5174, proxy:{'/api':{target:'http://127.0.0.1:3101',changeOrigin:false,ws:true}}},
}));
