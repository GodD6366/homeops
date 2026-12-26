if (process.env.ALLOW_DATABASE_SCHEMA_CHANGES !== 'true') {
  console.error(
    '已阻止 PostgreSQL migrate dev：本地开发可能连接 Dokploy 生产库。确需修改 schema 时请显式设置 ALLOW_DATABASE_SCHEMA_CHANGES=true。',
  );
  process.exit(1);
}
