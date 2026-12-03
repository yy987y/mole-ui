#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const SERVER_VERSION = '1.2.0';
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 47621);
const HOME = os.homedir();
const MOLE_CONFIG_DIR = path.join(HOME, '.config', 'mole');
const CLEAN_LIST_PATH = path.join(MOLE_CONFIG_DIR, 'clean-list.txt');
const WHITELIST_PATH = path.join(MOLE_CONFIG_DIR, 'whitelist');

const CATEGORY_META = {
  'User essentials': {
    title: '日常缓存与临时文件',
    desc: '系统和应用运行时留下的临时缓存，清理后可安全重建，不影响个人文件。',
    safety: '极安全',
    safetyLevel: 'high',
    icon: 'sparkles',
    order: 1,
  },
  'App caches': {
    title: '常用软件缓存',
    desc: '聊天、音乐、剪辑等软件自动保存的图片与临时缓存，不会删除聊天记录和文档。',
    safety: '极安全',
    safetyLevel: 'high',
    icon: 'apps',
    order: 2,
  },
  'Browsers': {
    title: '浏览器缓存',
    desc: '浏览网页时暂存的图片与脚本，清理后不会丢失书签、历史记录和已保存密码。',
    safety: '极安全',
    safetyLevel: 'high',
    icon: 'globe',
    order: 3,
  },
  'Developer tools': {
    title: '开发工具与包缓存',
    desc: 'Homebrew、Node、Python、Xcode 等工具下载的安装包和构建缓存，可重新获取。',
    safety: '安全',
    safetyLevel: 'medium',
    icon: 'code',
    order: 4,
  },
  'Apps & utilities': {
    title: '已卸载软件残留',
    desc: '曾经卸载过的软件留下的孤立配置文件和无用垃圾。',
    safety: '极安全',
    safetyLevel: 'high',
    icon: 'trash',
    order: 5,
  },
  'Application Support': {
    title: '应用辅助缓存数据',
    desc: '部分软件存放在 Application Support 里的日志、更新包与临时缓存。',
    safety: '建议先核对',
    safetyLevel: 'caution',
    icon: 'folder',
    order: 6,
  },
};

// 全局任务管理器（供增量轮询使用，彻底免疫 WKWebView/代理 SSE 断流）
let taskSeq = 0;
let currentTask = null;
let lastCleanResult = null;
let cachedApps = null;
let cachedAppsAt = 0;

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findInDirs(name, dirs) {
  for (const dir of dirs) {
    if (!dir) continue;
    const full = path.join(dir, name);
    if (isExecutable(full)) return full;
  }
  return null;
}

// 从 Finder / Dock 启动的 .app 继承不到终端里的 PATH，
// 拿到的通常只有 /usr/bin:/bin:/usr/sbin:/sbin。
// 而 Mole 官方安装脚本把 mo 放在 ~/.local/bin（真身是 ~/.config/mole/mole），
// 所以必须显式搜索这些目录，否则 spawn('mo') 必然报 ENOENT。
const EXTRA_BIN_DIRS = [
  path.join(HOME, '.local', 'bin'),
  path.join(HOME, 'bin'),
  path.join(MOLE_CONFIG_DIR),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

function resolveMoleBin() {
  const dirs = [
    ...EXTRA_BIN_DIRS,
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean),
  ];
  // 优先 `mo`（官方别名），退而使用 `mole`（同一个脚本，参数完全一致）
  return findInDirs('mo', dirs) || findInDirs('mole', dirs) || 'mo';
}

let cachedMoleBin = null;
function moleBin() {
  // 缓存结果，但文件被删/重装后自动重新解析，无需重启服务
  if (cachedMoleBin && isExecutable(cachedMoleBin)) return cachedMoleBin;
  cachedMoleBin = resolveMoleBin();
  return cachedMoleBin;
}

const MO_BIN = moleBin();
const PYTHON3_BIN =
  findInDirs('python3', ['/opt/homebrew/bin', '/usr/bin', '/usr/local/bin']) || 'python3';

function stripAnsi(str = '') {
  return str
    .replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/\r/g, '');
}

function parseSizeToBytes(sizeStr = '') {
  const m = String(sizeStr).trim().match(/^([\d.]+)\s*(B|KB|K|MB|M|GB|G|TB|T)$/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  const map = {
    B: 1,
    K: 1024,
    KB: 1024,
    M: 1024 ** 2,
    MB: 1024 ** 2,
    G: 1024 ** 3,
    GB: 1024 ** 3,
    T: 1024 ** 4,
    TB: 1024 ** 4,
  };
  return Math.round(val * (map[unit] || 1));
}

function formatBytes(bytes = 0) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

function parseLocalDate(str) {
  if (!str) return 0;
  const normalized = String(str).trim().replace(' ', 'T');
  const ts = Date.parse(normalized);
  return Number.isFinite(ts) ? ts : 0;
}

function readWhitelist() {
  if (!fs.existsSync(WHITELIST_PATH)) return [];
  const raw = fs.readFileSync(WHITELIST_PATH, 'utf8');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function writeWhitelist(entries) {
  fs.mkdirSync(MOLE_CONFIG_DIR, { recursive: true });
  const unique = Array.from(new Set(entries.map((e) => e.trim()).filter(Boolean)));
  const header = [
    '# Mole 保护名单（由 Mole 清理助手维护）',
    '# 下列路径在执行清理时将被自动跳过',
    '',
  ].join('\n');
  fs.writeFileSync(WHITELIST_PATH, header + unique.join('\n') + (unique.length ? '\n' : ''), 'utf8');
  return unique;
}

function isProtectedByWhitelist(targetPath, whitelist) {
  return whitelist.some((pattern) => {
    if (pattern === targetPath) return true;
    if (pattern.includes('*')) {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      try {
        return new RegExp(`^${escaped}$`).test(targetPath);
      } catch {
        return false;
      }
    }
    return targetPath.startsWith(pattern.endsWith('/') ? pattern : `${pattern}/`);
  });
}

function parseCleanList(history = null) {
  const whitelist = readWhitelist();
  if (!fs.existsSync(CLEAN_LIST_PATH)) {
    return {
      exists: false,
      stale: false,
      scannedAt: null,
      totalBytes: 0,
      totalFormatted: '0 B',
      totalItems: 0,
      categories: [],
    };
  }

  const stat = fs.statSync(CLEAN_LIST_PATH);
  const raw = fs.readFileSync(CLEAN_LIST_PATH, 'utf8');
  const lines = raw.split('\n');
  let scannedAt = stat.mtime.toISOString();
  let scannedTs = stat.mtimeMs;

  const categoryMap = new Map();
  let currentCat = 'User essentials';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('# Mole Cleanup Preview -')) {
      scannedAt = trimmed.replace('# Mole Cleanup Preview -', '').trim();
      const parsedTs = parseLocalDate(scannedAt);
      if (parsedTs) scannedTs = parsedTs;
      continue;
    }
    if (trimmed.startsWith('#')) continue;
    const secMatch = trimmed.match(/^===\s*(.+?)\s*===$/);
    if (secMatch) {
      currentCat = secMatch[1];
      if (!categoryMap.has(currentCat)) {
        categoryMap.set(currentCat, []);
      }
      continue;
    }

    const itemMatch = trimmed.match(/^(.+?)\s+#\s+([0-9.]+\s*[A-Za-z]+)$/);
    const itemPath = itemMatch ? itemMatch[1].trim() : trimmed;
    const sizeText = itemMatch ? itemMatch[2].trim() : '0B';
    const bytes = parseSizeToBytes(sizeText);
    const name = path.basename(itemPath) || itemPath;

    if (!categoryMap.has(currentCat)) {
      categoryMap.set(currentCat, []);
    }
    categoryMap.get(currentCat).push({
      path: itemPath,
      name,
      sizeText,
      bytes,
      protected: isProtectedByWhitelist(itemPath, whitelist),
    });
  }

  let stale = false;
  let lastCleanSession = null;
  if (history && Array.isArray(history.sessions)) {
    const realClean = history.sessions.find((s) => s.command === 'clean');
    if (realClean) {
      lastCleanSession = realClean;
      const cleanTs = parseLocalDate(realClean.ended_at || realClean.started_at);
      if (cleanTs && cleanTs > scannedTs) {
        stale = true;
      }
    }
  }

  if (stale) {
    return {
      exists: false,
      stale: true,
      lastCleanSession,
      scannedAt,
      totalBytes: 0,
      totalFormatted: '0 B',
      totalItems: 0,
      categories: [],
    };
  }

  let totalBytes = 0;
  let totalItems = 0;
  const categories = [];

  for (const [key, items] of categoryMap.entries()) {
    items.sort((a, b) => b.bytes - a.bytes);
    const catBytes = items.reduce((sum, it) => sum + (it.protected ? 0 : it.bytes), 0);
    const rawCatBytes = items.reduce((sum, it) => sum + it.bytes, 0);
    totalBytes += catBytes;
    totalItems += items.filter((it) => !it.protected).length;

    const meta = CATEGORY_META[key] || {
      title: key,
      desc: 'Mole 扫描到的可清理缓存与临时文件。',
      safety: '安全',
      safetyLevel: 'medium',
      icon: 'folder',
      order: 99,
    };

    categories.push({
      id: key,
      title: meta.title,
      desc: meta.desc,
      safety: meta.safety,
      safetyLevel: meta.safetyLevel,
      icon: meta.icon,
      order: meta.order,
      bytes: catBytes,
      rawBytes: rawCatBytes,
      sizeFormatted: formatBytes(catBytes),
      itemCount: items.length,
      protectedCount: items.filter((it) => it.protected).length,
      items: items.slice(0, 120),
      hasMore: items.length > 120,
    });
  }

  categories.sort((a, b) => b.bytes - a.bytes || a.order - b.order);

  return {
    exists: true,
    stale: false,
    lastCleanSession,
    scannedAt,
    totalBytes,
    totalFormatted: formatBytes(totalBytes),
    totalItems,
    categories,
  };
}

async function getDiskInfo() {
  try {
    const { stdout } = await execFileAsync('df', ['-k', '/']);
    const lines = stdout.trim().split('\n');
    const parts = lines[lines.length - 1].trim().split(/\s+/);
    const totalKB = Number(parts[1]) || 0;
    const availKB = Number(parts[3]) || 0;
    const totalBytes = totalKB * 1024;
    const availBytes = availKB * 1024;
    const usedBytes = Math.max(0, totalBytes - availBytes);
    const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;

    let level = 'good';
    let hint = '磁盘空间充足';
    if (availBytes < 20 * 1024 ** 3 || usedPercent >= 90) {
      level = 'danger';
      hint = '剩余空间紧张，建议立即清理';
    } else if (availBytes < 45 * 1024 ** 3 || usedPercent >= 80) {
      level = 'warn';
      hint = '剩余空间偏低，建议定期清理';
    }

    return {
      totalBytes,
      usedBytes,
      availBytes,
      totalFormatted: formatBytes(totalBytes),
      usedFormatted: formatBytes(usedBytes),
      availFormatted: formatBytes(availBytes),
      usedPercent,
      level,
      hint,
    };
  } catch (err) {
    return {
      totalBytes: 0,
      usedBytes: 0,
      availBytes: 0,
      totalFormatted: '--',
      usedFormatted: '--',
      availFormatted: '--',
      usedPercent: 0,
      level: 'good',
      hint: '无法读取磁盘状态',
      error: err.message,
    };
  }
}

async function getMoleVersion() {
  try {
    const { stdout } = await execFileAsync(moleBin(), ['--version'], { timeout: 5000 });
    const clean = stripAnsi(stdout).trim();
    const verMatch = clean.match(/Mole version\s+([^\n]+)/i);
    const osMatch = clean.match(/macOS:\s+([^\n]+)/i);
    return {
      installed: true,
      version: verMatch ? verMatch[1].trim() : '已安装',
      macos: osMatch ? osMatch[1].trim() : '',
    };
  } catch {
    return { installed: false, version: '未检测到', macos: '' };
  }
}

async function getHistory() {
  try {
    const { stdout } = await execFileAsync(moleBin(), ['history', '--json'], { timeout: 8000 });
    const parsed = JSON.parse(stdout);
    const sessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
    const realCleans = sessions.filter((s) => s.command === 'clean');
    const totalFreedBytes = realCleans.reduce((sum, s) => sum + parseSizeToBytes(s.size || '0B'), 0);
    return {
      sessions,
      totalFreedBytes,
      totalFreedFormatted: formatBytes(totalFreedBytes),
      cleanCount: realCleans.length,
    };
  } catch {
    return {
      sessions: [],
      totalFreedBytes: 0,
      totalFreedFormatted: '0 B',
      cleanCount: 0,
    };
  }
}

async function listInstalledApps(forceRefresh = false) {
  if (!forceRefresh && cachedApps && Date.now() - cachedAppsAt < 120_000) {
    return cachedApps;
  }
  try {
    const { stdout } = await execFileAsync(moleBin(), ['uninstall', '--list'], { timeout: 25000 });
    const parsed = JSON.parse(stdout);
    if (Array.isArray(parsed)) {
      const apps = parsed
        .map((a) => ({
          name: a.name || a.uninstall_name,
          cliName: a.uninstall_name || a.name,
          path: a.path || '',
          source: a.source || 'App',
          location: (a.path || '').startsWith(HOME) ? '用户应用' : '系统应用',
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      cachedApps = apps;
      cachedAppsAt = Date.now();
      return apps;
    }
  } catch {
    // 回退到本地目录扫描
  }

  const dirs = ['/Applications', path.join(HOME, 'Applications')];
  const apps = [];
  const seen = new Set();

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.name.endsWith('.app')) continue;
      const appName = entry.name.replace(/\.app$/, '');
      if (seen.has(appName.toLowerCase())) continue;
      seen.add(appName.toLowerCase());
      apps.push({
        name: appName,
        cliName: appName,
        path: path.join(dir, entry.name),
        source: 'App',
        location: dir.startsWith(HOME) ? '用户应用' : '系统应用',
      });
    }
  }
  apps.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  cachedApps = apps;
  cachedAppsAt = Date.now();
  return apps;
}

function translateProgressLine(line, mode) {
  const lower = line.toLowerCase();
  if (lower.includes('user essentials') || lower.includes('user cache')) return '正在处理日常系统缓存与日志…';
  if (lower.includes('browser')) return '正在处理浏览器临时缓存…';
  if (lower.includes('developer') || lower.includes('homebrew') || lower.includes('xcode') || lower.includes('brew')) {
    return '正在处理开发工具与 Homebrew 安装包缓存…';
  }
  if (lower.includes('application support')) return '正在处理应用辅助缓存数据…';
  if (lower.includes('app cache') || lower.includes('application cache')) return '正在处理常用软件缓存…';
  if (lower.includes('orphan') || lower.includes('leftover') || lower.includes('apps & utilities')) {
    return '正在处理已卸载软件的残留文件…';
  }
  if (lower.includes('trash')) return '正在检查废纸篓空间…';
  if (lower.includes('dns')) return '正在刷新网络与 DNS 缓存…';
  if (lower.includes('spotlight') || lower.includes('finder') || lower.includes('dock')) {
    return '正在刷新系统桌面与索引服务…';
  }
  if (lower.includes('user-level cleanup will proceed')) {
    return '已自动跳过需管理员密码的系统项，正在安全清理全部用户级缓存…';
  }
  if (mode === 'clean-run' && (lower.includes('cleaning') || lower.includes('freed') || lower.includes('removed'))) {
    return '正在安全清理缓存与临时文件…';
  }
  if (mode === 'uninstall-run' && (lower.includes('removing') || lower.includes('trashing') || lower.includes('uninstall'))) {
    return '正在将软件本体及残留文件安全移入废纸篓…';
  }
  return null;
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// 用 Python PTY 驱动需要真实终端确认的 mo uninstall <app>（且避免卡在 sudo 密码提示）
const PTY_UNINSTALL_PY = `
import os, pty, select, signal, subprocess, sys, time

cmd = sys.argv[1:]
master, slave = pty.openpty()
env = os.environ.copy()
env["NO_COLOR"] = "1"
env["TERM"] = "xterm-256color"

proc = subprocess.Popen(
    cmd,
    stdin=slave,
    stdout=slave,
    stderr=slave,
    env=env,
    close_fds=True,
    start_new_session=True,
)
os.close(slave)

confirmed = False
buf = ""
start_ts = time.time()

def forward_sig(signum, frame):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except Exception:
        pass
    sys.exit(143)

signal.signal(signal.SIGTERM, forward_sig)
signal.signal(signal.SIGINT, forward_sig)

while True:
    r, _, _ = select.select([master], [], [], 0.25)
    if r:
        try:
            data = os.read(master, 4096)
        except OSError:
            break
        if not data:
            break
        text = data.decode("utf-8", errors="replace")
        sys.stdout.write(text)
        sys.stdout.flush()
        buf = (buf + text)[-2000:]
        if not confirmed and ("confirm" in buf.lower() and "cancel" in buf.lower()):
            time.sleep(0.15)
            os.write(master, b"\\r")
            confirmed = True
        elif "password:" in buf.lower() or "admin required" in buf.lower():
            sys.stdout.write("\\n[MOLE_UI_NEED_ADMIN] 该应用需要管理员密码授权，请点击界面提示在终端中完成授权卸载。\\n")
            sys.stdout.flush()
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except Exception:
                pass
            break
    if proc.poll() is not None:
        # 读完残余输出
        while True:
            r2, _, _ = select.select([master], [], [], 0.05)
            if not r2:
                break
            try:
                d2 = os.read(master, 4096)
                if not d2:
                    break
                sys.stdout.write(d2.decode("utf-8", errors="replace"))
                sys.stdout.flush()
            except OSError:
                break
        break
    if time.time() - start_ts > 300:
        sys.stdout.write("\\n[MOLE_UI_TIMEOUT] 卸载等待超时，已自动中止。\\n")
        sys.stdout.flush()
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except Exception:
            pass
        break

os.close(master)
sys.exit(proc.wait())
`;

function serializeTask(task, since = 0) {
  if (!task) return null;
  const startIdx = Math.max(0, Math.min(Number(since) || 0, task.logs.length));
  return {
    id: task.id,
    mode: task.mode,
    app: task.app || null,
    appLabel: task.appLabel || null,
    command: task.command,
    status: task.status, // 'running' | 'done' | 'error' | 'cancelled'
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    stageText: task.stageText,
    detailLine: task.detailLine,
    progressCount: task.progressCount,
    totalLogs: task.logs.length,
    nextSince: task.logs.length,
    newLogs: task.logs.slice(startIdx),
    exitCode: task.exitCode,
    needAdmin: task.needAdmin,
    result: task.result,
  };
}

function buildTaskSpec(mode, app) {
  if (mode === 'clean-preview') {
    return {
      args: ['clean', '--dry-run'],
      displayCmd: 'mo clean --dry-run',
      stdinPayload: ' ',
      usePtyUninstall: false,
      initialStage: '正在深度扫描可安全清理的缓存…',
    };
  }
  if (mode === 'clean-run') {
    return {
      args: ['clean'],
      displayCmd: 'mo clean',
      stdinPayload: ' ',
      usePtyUninstall: false,
      initialStage: '正在准备安全清理缓存（大缓存通常需要 1~3 分钟）…',
    };
  }
  if (mode === 'optimize-preview') {
    return {
      args: ['optimize', '--dry-run'],
      displayCmd: 'mo optimize --dry-run',
      stdinPayload: '',
      usePtyUninstall: false,
      initialStage: '正在体检系统可优化项目…',
    };
  }
  if (mode === 'optimize-run') {
    return {
      args: ['optimize'],
      displayCmd: 'mo optimize',
      stdinPayload: '',
      usePtyUninstall: false,
      initialStage: '正在刷新系统缓存与服务…',
    };
  }
  if (mode === 'uninstall-preview') {
    if (!app || /[;&|`$]/.test(app)) throw new Error('无效的应用名称');
    return {
      args: ['uninstall', '--dry-run', app],
      displayCmd: `mo uninstall --dry-run "${app}"`,
      stdinPayload: '',
      usePtyUninstall: false,
      initialStage: `正在扫描「${app}」的相关残留文件…`,
    };
  }
  if (mode === 'uninstall-run') {
    if (!app || /[;&|`$]/.test(app)) throw new Error('无效的应用名称');
    return {
      args: ['uninstall', app],
      displayCmd: `mo uninstall "${app}"`,
      stdinPayload: null,
      usePtyUninstall: true,
      initialStage: `正在安全卸载「${app}」并移入废纸篓…`,
    };
  }
  throw new Error(`不支持的任务类型: ${mode}`);
}

async function startBackgroundTask({ mode, app = '', appLabel = '' }) {
  if (currentTask && currentTask.status === 'running') {
    if (currentTask.mode === mode && (currentTask.app || '') === (app || '')) {
      return { reused: true, task: currentTask };
    }
    const err = new Error('当前已有任务正在运行，请等待完成或先点击「停止」。');
    err.statusCode = 409;
    throw err;
  }

  const spec = buildTaskSpec(mode, app);
  const beforeDisk = mode === 'clean-run' ? await getDiskInfo() : null;
  if (mode === 'clean-preview') {
    lastCleanResult = null;
  }

  const baseEnv = {
    ...process.env,
    NO_COLOR: '1',
    TERM: 'dumb',
    PATH: [...new Set([
      ...EXTRA_BIN_DIRS,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
      ...(process.env.PATH || '').split(path.delimiter),
    ])].filter(Boolean).join(path.delimiter),
  };

  let child;
  if (spec.usePtyUninstall) {
    child = spawn(PYTHON3_BIN, ['-u', '-c', PTY_UNINSTALL_PY, moleBin(), ...spec.args], {
      detached: true,
      env: baseEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } else {
    child = spawn(moleBin(), spec.args, {
      detached: true,
      env: baseEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (spec.stdinPayload !== null && child.stdin.writable) {
      child.stdin.write(spec.stdinPayload);
      child.stdin.end();
    }
  }

  taskSeq += 1;
  const task = {
    id: `task-${taskSeq}-${Date.now()}`,
    child,
    mode,
    app,
    appLabel: appLabel || app,
    command: spec.displayCmd,
    status: 'running',
    startedAt: Date.now(),
    endedAt: null,
    stageText: spec.initialStage,
    detailLine: '',
    progressCount: 0,
    logs: [`$ ${spec.displayCmd}`],
    exitCode: null,
    needAdmin: false,
    cancelled: false,
    result: null,
  };

  currentTask = task;

  let buffer = '';
  const pushLine = (rawLine) => {
    const clean = stripAnsi(rawLine).trim();
    if (!clean) return;
    if (clean.includes('[MOLE_UI_NEED_ADMIN]')) {
      task.needAdmin = true;
    }
    task.logs.push(clean);
    if (task.logs.length > 800) {
      task.logs.splice(1, task.logs.length - 800);
    }
    task.progressCount += 1;
    task.detailLine = clean.slice(0, 100);
    const stage = translateProgressLine(clean, mode);
    if (stage) {
      task.stageText = stage;
    }
  };

  const handleChunk = (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      pushLine(rawLine);
    }
  };

  child.stdout.on('data', handleChunk);
  child.stderr.on('data', handleChunk);

  child.on('error', (err) => {
    const message =
      err.code === 'ENOENT'
        ? `找不到 mo 命令（Mole 未安装，或安装在非标准目录：${MO_BIN}）。请先安装 Mole，或把 mo 链接到 ~/.local/bin、/opt/homebrew/bin 后重启本应用。`
        : err.message;
    pushLine(`启动失败：${message}`);
    task.status = 'error';
    task.endedAt = Date.now();
    task.result = { error: message };
  });

  child.on('close', async (code) => {
    if (buffer.trim()) pushLine(buffer);
    task.exitCode = code;

    try {
      if (mode === 'clean-preview') {
        const [disk, history] = await Promise.all([getDiskInfo(), getHistory()]);
        task.result = { report: parseCleanList(history), disk, history };
      } else if (mode === 'clean-run') {
        const [afterDisk, history] = await Promise.all([getDiskInfo(), getHistory()]);
        const freedDelta = beforeDisk ? Math.max(0, afterDisk.availBytes - beforeDisk.availBytes) : 0;
        const freedDeltaFormatted = formatBytes(freedDelta);
        if (!task.cancelled) {
          lastCleanResult = {
            finishedAt: new Date().toISOString(),
            freedDelta,
            freedDeltaFormatted,
          };
        }
        task.result = {
          disk: afterDisk,
          history,
          freedDelta,
          freedDeltaFormatted,
          report: parseCleanList(history),
        };
      } else if (mode === 'optimize-run' || mode === 'optimize-preview') {
        const [disk, history] = await Promise.all([getDiskInfo(), getHistory()]);
        task.result = { disk, history };
      } else if (mode === 'uninstall-run') {
        const [apps, disk, history] = await Promise.all([
          listInstalledApps(true),
          getDiskInfo(),
          getHistory(),
        ]);
        task.result = { apps, disk, history };
      } else {
        task.result = {};
      }
    } catch (e) {
      task.result = { error: e.message };
    }

    task.endedAt = Date.now();
    if (task.cancelled) {
      task.status = 'cancelled';
    } else if (code !== 0 && !task.needAdmin && mode !== 'optimize-preview') {
      task.status = 'error';
    } else {
      task.status = 'done';
    }
  });

  return { reused: false, task };
}

function cancelCurrentTask() {
  if (!currentTask || currentTask.status !== 'running') return false;
  currentTask.cancelled = true;
  if (currentTask.child && !currentTask.child.killed) {
    try {
      process.kill(-currentTask.child.pid, 'SIGTERM');
    } catch {
      try {
        currentTask.child.kill('SIGTERM');
      } catch {}
    }
  }
  return true;
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.json': 'application/json; charset=utf-8',
  }[ext] || 'application/octet-stream';

  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const { pathname, searchParams } = url;

  try {
    // 毫秒级健康检查接口（供原生 App 启动探测，永不超时）
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        version: SERVER_VERSION,
        pid: process.pid,
        busy: Boolean(currentTask && currentTask.status === 'running'),
      });
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      const [disk, mole, history] = await Promise.all([
        getDiskInfo(),
        getMoleVersion(),
        getHistory(),
      ]);
      const report = parseCleanList(history);
      const whitelist = readWhitelist();
      const running = Boolean(currentTask && currentTask.status === 'running');
      return sendJson(res, 200, {
        serverVersion: SERVER_VERSION,
        disk,
        mole,
        history,
        report,
        whitelistCount: whitelist.length,
        busy: running,
        activeTask: running ? serializeTask(currentTask, 0) : null,
        lastCleanResult,
      });
    }

    // 统一的任务启动 / 状态增量轮询 / 取消接口（彻底替代不稳定的 SSE）
    if (req.method === 'POST' && pathname === '/api/tasks/start') {
      const body = await readBody(req);
      const { reused, task } = await startBackgroundTask({
        mode: String(body.mode || ''),
        app: String(body.app || ''),
        appLabel: String(body.appLabel || ''),
      });
      return sendJson(res, 200, { ok: true, reused, task: serializeTask(task, 0) });
    }

    if (req.method === 'GET' && pathname === '/api/tasks/status') {
      const since = Number(searchParams.get('since') || 0);
      const taskId = searchParams.get('id') || '';
      if (!currentTask || (taskId && currentTask.id !== taskId)) {
        return sendJson(res, 200, { ok: true, hasTask: false, task: null });
      }
      return sendJson(res, 200, {
        ok: true,
        hasTask: true,
        task: serializeTask(currentTask, since),
      });
    }

    if (req.method === 'POST' && (pathname === '/api/tasks/cancel' || pathname === '/api/cancel')) {
      return sendJson(res, 200, { ok: cancelCurrentTask() });
    }

    // 当卸载或深度清理需要管理员密码时，一键唤起 macOS 终端自动执行对应命令
    if (req.method === 'POST' && pathname === '/api/open-terminal') {
      const body = await readBody(req);
      const cmd = String(body.command || '').trim();
      if (!cmd || !/^mo\s+/.test(cmd) || /[;&|`$<>]/.test(cmd)) {
        return sendJson(res, 400, { error: '不支持的终端命令' });
      }
      const escaped = cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      await execFileAsync('osascript', [
        '-e',
        `tell application "Terminal" to do script "${escaped}"`,
        '-e',
        'tell application "Terminal" to activate',
      ]);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/scan-report') {
      const history = await getHistory();
      return sendJson(res, 200, parseCleanList(history));
    }

    if (req.method === 'GET' && pathname === '/api/history') {
      return sendJson(res, 200, await getHistory());
    }

    if (req.method === 'GET' && pathname === '/api/whitelist') {
      return sendJson(res, 200, { entries: readWhitelist(), filePath: WHITELIST_PATH });
    }

    if (req.method === 'POST' && pathname === '/api/whitelist/add') {
      const body = await readBody(req);
      const target = String(body.path || '').trim();
      if (!target || !target.startsWith('/')) {
        return sendJson(res, 400, { error: '请提供有效的绝对路径' });
      }
      const next = writeWhitelist([...readWhitelist(), target]);
      const history = await getHistory();
      return sendJson(res, 200, { entries: next, report: parseCleanList(history) });
    }

    if (req.method === 'POST' && pathname === '/api/whitelist/remove') {
      const body = await readBody(req);
      const target = String(body.path || '').trim();
      const next = writeWhitelist(readWhitelist().filter((p) => p !== target));
      const history = await getHistory();
      return sendJson(res, 200, { entries: next, report: parseCleanList(history) });
    }

    if (req.method === 'POST' && pathname === '/api/reveal') {
      const body = await readBody(req);
      const target = String(body.path || '').trim();
      if (!target || !target.startsWith('/') || !fs.existsSync(target)) {
        return sendJson(res, 404, { error: '该文件或文件夹已不存在' });
      }
      await execFileAsync('open', ['-R', target]);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/apps') {
      const refresh = searchParams.get('refresh') === '1';
      return sendJson(res, 200, { apps: await listInstalledApps(refresh) });
    }

    if (req.method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    sendJson(res, err.statusCode || 500, { error: err.message || '服务器内部错误' });
  }
});

server.requestTimeout = 0;
server.keepAliveTimeout = 65_000;

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`端口 ${PORT} 已被运行中的 Mole 清理助手占用，跳过重复启动。`);
    process.exit(0);
  }
  console.error('Mole 清理助手服务错误:', err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Mole 清理助手 v${SERVER_VERSION} 已启动: http://${HOST}:${PORT}`);
});
