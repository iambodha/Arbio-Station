import { randomUUID } from 'node:crypto';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir:'./tests/browser', timeout:45_000, expect:{timeout:10_000}, workers:1,
  reporter:'list', outputDir:'test-results/browser',
  use:{baseURL:'http://127.0.0.1:5174',channel:'chrome',headless:true,viewport:{width:1440,height:1000},
    launchOptions:{args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']},
    screenshot:'only-on-failure',trace:'off'},
  webServer:[
    {command:'node --import tsx apps/server/src/index.ts',url:'http://127.0.0.1:3101/api/health',reuseExistingServer:false,
      env:{HOST:'127.0.0.1',PORT:'3101',WEB_ORIGIN:'http://127.0.0.1:5174',PUBLIC_BASE_URL:'http://127.0.0.1:3101',DATA_DIR:`.data/e2e/${randomUUID()}`,ARBIO_STATION_UNIT_ID:'demo-unit-01',GOOGLE_API_KEY:'',GRADIUM_API_KEY:'',VONAGE_APPLICATION_ID:'',VONAGE_PRIVATE_KEY_PATH:'',QONTEXT_API_KEY:'',TAVILY_API_KEY:''}},
    {command:'pnpm exec vite --config playwright.vite.config.ts',url:'http://127.0.0.1:5174',reuseExistingServer:false},
  ],
});
