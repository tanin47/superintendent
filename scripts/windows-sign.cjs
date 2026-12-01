const { spawnSync } = require('node:child_process');

module.exports = function sign(file) {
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
  console.log(`Signed ${file}`);
};
