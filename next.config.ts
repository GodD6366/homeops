import { networkInterfaces } from 'node:os';

import type { NextConfig } from 'next';

function getLocalDevOrigins(): string[] {
  const origins = new Set(['127.0.0.1']);
  Object.values(networkInterfaces()).forEach((entries) => {
    entries?.forEach((entry) => {
      if (entry.family === 'IPv4' && !entry.internal) origins.add(entry.address);
    });
  });
  return [...origins];
}

const nextConfig: NextConfig = {
  // 部署时可先构建到隔离目录，再平滑切换产物，避免运行中的静态分块被提前替换。
  distDir: process.env.NEXT_DIST_DIR?.trim() || '.next',
  // 允许手机等局域网设备加载开发态的 _next 资源；生产环境不使用此配置。
  allowedDevOrigins: getLocalDevOrigins(),
  // 固定为当前仓库，避免误把用户目录中的其他 lockfile 当作工作区根目录。
  turbopack: {
    root: process.cwd(),
  },
  transpilePackages: ['openhome-3d'],
  // output: 'standalone',
  experimental: {
    // 允许较大的请求体
    largePageDataBytes: 10 * 1024 * 1024, // 10MB
  },
  // 服务器端外部包配置，防止 Turbopack 尝试打包 Prisma Client / SMB FFI 原生模块
  serverExternalPackages: ['@prisma/client', 'prisma', '@openinc/smb-client', 'koffi', 'webdav'],
};

export default nextConfig;
