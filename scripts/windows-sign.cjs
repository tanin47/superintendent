const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function codeSign(file) {
  const result = spawnSync('cmd.exe', [
    '/c',
    'CodeSignTool.bat',
    'sign',
    `-input_file_path=${file}`,
    `-username=${process.env.SSL_COM_USERNAME}`,
    `-password=${process.env.SSL_COM_PASSWORD}`,
    `-totp_secret=${process.env.SSL_COM_TOTP_SECRET}`,
    '-override',
  ], { cwd: process.env.CODESIGN_TOOL_DIR, encoding: 'utf8' });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  // CodeSignTool exits with 0 even when signing fails, so check its output too.
  if (result.status !== 0 || !output.includes('Code signed successfully')) {
    throw new Error(`Signing ${file} failed: ${result.error?.message ?? output}`);
  }
}

module.exports = function sign(file) {
  if (path.extname(file) === '.node') {
    // CodeSignTool picks the format by extension and rejects .node, which is a regular DLL.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-'));
    const dll = path.join(dir, `${path.basename(file, '.node')}.dll`);
    try {
      fs.copyFileSync(file, dll);
      codeSign(dll);
      fs.copyFileSync(dll, file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } else {
    codeSign(file);
  }
  console.log(`Signed ${file}`);
};
