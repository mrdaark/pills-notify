import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests/e2e', use: { browserName: 'chromium', viewport: {width:393,height:852} } });
