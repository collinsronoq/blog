import { defineConfig } from 'vitest/config';
// Tests erase data, so they use their own database and ignore DATABASE_URL.
const testDatabase=process.env.TEST_DATABASE_URL??'postgres://blog:blog@localhost:55432/blog_test';
export default defineConfig({test:{fileParallelism:false,env:{DATABASE_URL:testDatabase},globalSetup:'./tests/global-setup.ts'}});
