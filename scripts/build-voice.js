// Compiles the Windows speech helper with the C# compiler that ships with Windows.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const fw = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const csc = path.join(fw, 'csc.exe');
const speech = path.join(fw, 'WPF', 'System.Speech.dll');
const root = path.join(__dirname, '..');
const outDir = path.join(root, 'build');

for (const f of [csc, speech]) {
  if (!fs.existsSync(f)) { console.error(`Missing ${f}`); process.exit(1); }
}
fs.mkdirSync(outDir, { recursive: true });
for (const [exe, src, refs] of [['helm-voice.exe', 'HelmVoice.cs', [`/reference:${speech}`]], ['helm-input.exe', 'HelmInput.cs', []]]) {
  const out = path.join(outDir, exe);
  execFileSync(csc, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', ...refs, `/out:${out}`,
    path.join(root, 'src', 'voice', src)], { stdio: 'inherit' });
  console.log(`Built ${path.relative(root, out)}`);
}
