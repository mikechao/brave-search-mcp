import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const reportDir = path.resolve('build-reports');
const moduleSizesPath = path.join(reportDir, 'bundle-modules.server.json');
const reportJsonPath = path.join(reportDir, 'bundle-report.server.json');
const reportTextPath = path.join(reportDir, 'bundle-report.server.txt');
const topCount = 30;

if (!fs.existsSync(moduleSizesPath)) {
  throw new Error(`Missing module sizes: ${moduleSizesPath}. Run pnpm run build:server.`);
}

const { outputFile, outputBytes, modules } = JSON.parse(fs.readFileSync(moduleSizesPath, 'utf8'));
const totalRenderedLength = modules.reduce((total, module) => total + module.renderedLength, 0);
const topContributors = modules
  .sort((a, b) => b.renderedLength - a.renderedLength)
  .slice(0, topCount)
  .map(module => ({
    ...module,
    percentOfRenderedModules: Number(
      ((module.renderedLength / totalRenderedLength) * 100).toFixed(2),
    ),
  }));

const report = {
  generatedAt: new Date().toISOString(),
  moduleSizes: path.relative(process.cwd(), moduleSizesPath),
  outputFile,
  outputBytes,
  contributorsCount: modules.length,
  topContributors,
};

fs.writeFileSync(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
}

const lines = [
  'Brave Search MCP bundle report',
  `Generated: ${report.generatedAt}`,
  `Module sizes: ${report.moduleSizes}`,
  `Output: ${outputFile} (${formatBytes(outputBytes)})`,
  '',
  `Top ${topContributors.length} contributors by rendered module size before minification:`,
];

for (const [index, item] of topContributors.entries()) {
  const rank = String(index + 1).padStart(2, '0');
  const percent = item.percentOfRenderedModules.toFixed(2);
  lines.push(`${rank}. ${item.path} - ${formatBytes(item.renderedLength)} (${percent}%)`);
}

if (topContributors.length === 0) {
  lines.push('No rendered module sizes were reported.');
}

fs.writeFileSync(reportTextPath, `${lines.join('\n')}\n`);

console.log(
  `Bundle analysis written to ${path.relative(process.cwd(), reportJsonPath)} and ${path.relative(process.cwd(), reportTextPath)}.`,
);
