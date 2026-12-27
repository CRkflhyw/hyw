/**
 * 自动更新的纯逻辑（不依赖 Electron，方便单独自检）。
 *
 * 更新源固定是官方 GitHub 仓库的 Releases；版本号形如 v3.1.6。
 * 安装包命名和打包工作流保持一致：
 *   Windows: hyw-<tag>-win-setup.exe
 *   Linux:   hyw-<tag>-linux.deb
 */
const OWNER = 'CRkflhyw';
const REPO = 'hyw';

/** 只接受 v1.2.3 / v1.2.3.4 这种标签，避免把任意字符串拼进下载路径 */
const TAG_PATTERN = /^v?\d+(?:\.\d+){1,3}$/;

function normalizeVersion(value) {
  return String(value ?? '').trim().replace(/^v/i, '');
}

function versionParts(value) {
  return normalizeVersion(value)
    .split(/[.\-+]/)
    .slice(0, 4)
    .map((part) => {
      const number = Number.parseInt(part, 10);
      return Number.isFinite(number) ? number : 0;
    });
}

/** 比较两个版本号：a > b 返回 1，a < b 返回 -1，相同返回 0 */
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(left.length, right.length, 4);
  for (let i = 0; i < length; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l !== r) return l > r ? 1 : -1;
  }
  return 0;
}

function isValidTag(tag) {
  return TAG_PATTERN.test(String(tag ?? '').trim());
}

/** 从 https://github.com/.../releases/tag/v3.1.6 里取标签 */
function tagFromReleaseUrl(url) {
  try {
    const match = String(url).match(/\/releases\/tag\/([^/?#]+)/);
    if (!match) return null;
    const tag = decodeURIComponent(match[1]);
    return isValidTag(tag) ? tag : null;
  } catch {
    return null;
  }
}

/** 从 releases/latest 的页面 HTML 里找最新标签（GitHub API 限流时的兜底） */
function tagFromReleaseHtml(html) {
  const text = String(html ?? '');
  const patterns = [
    /\/releases\/tag\/(v\d+(?:\.\d+){1,3})(?=["'?#/])/i,
    /<title>\s*Release\s+(v\d+(?:\.\d+){1,3})\b/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && isValidTag(match[1])) return match[1];
  }
  return null;
}

function assetNameFor(platform, tag) {
  if (!isValidTag(tag)) return null;
  if (platform === 'win32') return `hyw-${tag}-win-setup.exe`;
  if (platform === 'linux') return `hyw-${tag}-linux.deb`;
  return null;
}

function assetUrlFor(tag, platform) {
  const name = assetNameFor(platform, tag);
  if (!name) return null;
  return `https://github.com/${OWNER}/${REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
}

function releaseUrlFor(tag) {
  return `https://github.com/${OWNER}/${REPO}/releases/tag/${encodeURIComponent(tag)}`;
}

function latestReleasePageUrl() {
  return `https://github.com/${OWNER}/${REPO}/releases/latest`;
}

function latestApiUrl() {
  return `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
}

module.exports = {
  OWNER,
  REPO,
  compareVersions,
  isValidTag,
  normalizeVersion,
  tagFromReleaseUrl,
  tagFromReleaseHtml,
  assetNameFor,
  assetUrlFor,
  releaseUrlFor,
  latestReleasePageUrl,
  latestApiUrl,
};
