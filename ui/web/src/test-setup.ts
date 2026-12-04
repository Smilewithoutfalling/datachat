// vitest 全局准备（vite.config.ts test.setupFiles）。
// #224：Shell 把读坏的数据集记在本机 localStorage；jsdom 的 localStorage 在同一测试文件内共享，每条测试前清掉这一项。
import { beforeEach } from "vitest";

beforeEach(() => localStorage.removeItem("datachat.failedDatasets"));
