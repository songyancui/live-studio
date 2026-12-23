import { fileURLToPath } from 'node:url';
import { initializeAdmin, readAdminHash } from '../src/admin-auth.mjs';

const path = fileURLToPath(new URL('../config/admin.json', import.meta.url));
const args = process.argv.slice(2);
try {
  if (!args.length) {
    await initializeAdmin(path);
    console.log('已生成 config/admin.json，请在本机查看并妥善保管。');
  } else if (args.length === 1 && args[0] === '--export-hash') {
    process.stdout.write(JSON.stringify(await readAdminHash(path)) + '\n');
  } else {
    throw new Error('用法：node scripts/init-admin.mjs [--export-hash]');
  }
} catch (error) {
  if (error.code === 'EEXIST') console.error('config/admin.json 已存在，未覆盖。');
  else if (error.code === 'ENOENT') console.error('未找到 config/admin.json，请先初始化。');
  else console.error(error.message);
  process.exitCode = 1;
}
