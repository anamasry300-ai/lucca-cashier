/**
 * فحص قبل الاختبارات: لو الحزم مش متسطّبة، نقول للمطوّر "شغّل npm install"
 * بدل ما 11 ملف اختبار يفشلوا برسالة "Cannot find module" مضلّلة.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const needed = ['fake-indexeddb/auto'];
const missing = needed.filter((id) => {
  try { require.resolve(id); return false; } catch (e) { return true; }
});

if (missing.length) {
  console.error('');
  console.error('⚠️  الحزم مش متسطّبة: ' + missing.join(', '));
  console.error('   شغّل الأول:  npm install');
  console.error('   بعدها:      npm test');
  console.error('');
  process.exit(1);
}
