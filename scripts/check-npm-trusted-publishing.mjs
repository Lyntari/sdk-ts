// Fails unless this runner can use npm trusted publishing (OIDC):
// npm CLI 11.5.1+ on Node 22.14.0+ (https://docs.npmjs.com/trusted-publishers).
// Run by publish.yml before publishing, and by ci.yml on its Node 24 leg so a
// pull request shows the check passing before a release tag is pushed.
import { execSync } from 'node:child_process';

const atLeast = (version, min) => {
  const a = version.split('.').map((n) => parseInt(n, 10));
  const b = min.split('.').map((n) => parseInt(n, 10));
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
};

const node = process.versions.node;
const npm = execSync('npm --version').toString().trim();
console.log(`node ${node}, npm ${npm}`);

if (!atLeast(node, '22.14.0') || !atLeast(npm, '11.5.1')) {
  console.error('npm trusted publishing needs Node 22.14.0+ and npm 11.5.1+.');
  process.exit(1);
}
