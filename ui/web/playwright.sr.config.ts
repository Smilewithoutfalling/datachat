import { devices } from "@playwright/test";
import { withGuidepup } from "@guidepup/playwright";

// 真实读屏（#223）：Guidepup 在 Windows runner 上起 NVDA，断言它实际念了什么。
// 只在 .github/workflows/screenreader.yml 里跑（Windows + @guidepup/setup 装好 NVDA）；本机 / Linux 不跑。
// 只要 fake 后端（场景由 PUT /settings 的 model 名决定，见 tests/fake_llm.py）。端口规则同 playwright.config.ts（#44）。
process.env.E2E_PORT ??= String(10000 + 3 * Math.floor(Math.random() * 6000));
const PORT = Number(process.env.E2E_PORT);
const FAKE_LLM_PORT = PORT + 1;
export const SR_TOKEN = "sr-token-not-secret";

export default withGuidepup({
  testDir: "sr",
  timeout: 3 * 60_000,
  retries: 2, // NVDA 起停偶发抢焦点失败，Guidepup 官方示例同样 retries: 2
  reportSlowTests: null,
  reporter: [["list"]],
  use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${PORT}`, video: "retain-on-failure" },
  projects: [{ name: "nvda-chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: `python -m tests.fake_llm --port ${FAKE_LLM_PORT}`,
      cwd: "../..",
      url: `http://127.0.0.1:${FAKE_LLM_PORT}/health`,
      env: { PYTHONUTF8: "1" },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `python -m app.server --port ${PORT} --token ${SR_TOKEN} --home ui/web/test-results/home-sr`,
      cwd: "../..",
      url: `http://127.0.0.1:${PORT}/health`,
      env: {
        DATACHAT_WEB_DIST: "ui/web/dist",
        PYTHON_KEYRING_BACKEND: "keyring.backends.fail.Keyring",
        PYTHONUTF8: "1",
        DEEPSEEK_API_KEY: "fake-key-not-secret",
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${FAKE_LLM_PORT}/v1`,
        DEEPSEEK_MODEL: "ok",
        DATACHAT_LLM_MAX_RETRIES: "0",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
