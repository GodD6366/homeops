import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    '.next-demo/**',
    '.next-staging/**',
    'out/**', 'dist/**',
    'build/**',
    'next-env.d.ts',
    // 额外忽略
    '.ikuai-cli/**',
    '.data/**',
    // 独立编译的 HomeLab OS 前端使用上游依赖和类型配置
    'scripts/netdash-v2/overlay/**',
    // Prisma 双客户端（构建产物）
    'src/generated/**',
    'packages/openhome-3d/**',
  ]),
]);

export default eslintConfig;
