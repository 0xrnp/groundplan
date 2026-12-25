import { defineConfig, devices } from "@playwright/test";

/** Runs against the built app with made-up databases; needs no Postgres. */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: "http://127.0.0.1:4173", viewport: { width: 1440, height: 900 }, trace: "retain-on-failure" },
  webServer: { command: "pnpm vite preview --host 127.0.0.1 --port 4173 --strictPort", url: "http://127.0.0.1:4173", reuseExistingServer: false },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    // Playwright's Firefox does not start on every Mac, so it runs where the checks do.
    ...(process.env.CI ? [{ name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } } }] : []),
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  ],
});
