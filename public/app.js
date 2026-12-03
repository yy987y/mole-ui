const state = {
  overview: null,
  report: null,
  apps: [],
  appsLoaded: false,
  busy: false,
  activeTaskId: null,
  activeTaskMode: null,
  logCursor: 0,
  pollTimer: null,
  elapsedTimer: null,
  taskStartedAt: 0,
  detailsOpen: false,
  expandedCats: new Set(),
  showAllCats: new Set(),
  modalConfirmAction: null,
};

const ICON_MAP = {
  sparkles: '✨',
  apps: '🧩',
  globe: '🌐',
  code: '🛠️',
  trash: '🧹',
  folder: '📁',
};

const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 3000) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => {
    el.hidden = true;
  }, duration);
}

function appendLog(line) {
  const term = $('logTerminal');
  if (term.textContent === '等待执行操作…' || term.textContent === '日志已清空。') {
    term.textContent = '';
  }
  term.textContent += `${line}\n`;
  term.scrollTop = term.scrollHeight;
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function startElapsedTicker(startedAt, prefixLabel) {
  stopElapsedTicker();
  state.taskStartedAt = startedAt || Date.now();
  const update = () => {
    const elapsed = formatElapsed(Date.now() - state.taskStartedAt);
    $('orbSub').textContent = `${prefixLabel} · ${elapsed}`;
  };
  update();
  state.elapsedTimer = setInterval(update, 1000);
}

function stopElapsedTicker() {
  if (state.elapsedTimer) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function setConnPill(text) {
  $('activeCmdPill').textContent = text;
}

function renderDisk(disk) {
  if (!disk) return;
  const pill = $('diskStatusPill');
  pill.textContent = disk.hint || '正常';
  pill.className = `disk-status-pill ${disk.level === 'good' ? '' : disk.level}`;

  const bar = $('diskBarFill');
  bar.style.width = `${Math.min(100, Math.max(2, disk.usedPercent || 0))}%`;
  bar.className = `disk-bar-fill ${disk.level === 'good' ? '' : disk.level}`;

  $('diskMetaText').textContent = `剩余可用 ${disk.availFormatted} · 已使用 ${disk.usedFormatted} / 共 ${disk.totalFormatted}（${disk.usedPercent}%）`;
}

function renderHeroFromReport(report, justCleanedInfo = null) {
  const orb = $('heroOrbBtn');
  const eyebrow = $('orbEyebrow');
  const value = $('orbValue');
  const sub = $('orbSub');
  const title = $('heroTitle');
  const desc = $('heroDesc');
  const btnStartScan = $('btnStartScan');
  const btnRunClean = $('btnRunClean');
  const btnRescan = $('btnRescan');
  const btnCancel = $('btnCancelTask');
  const detailsWrap = $('detailsToggleWrap');
  const navBadge = $('navCleanBadge');

  stopElapsedTicker();
  orb.classList.remove('is-busy', 'state-ready', 'state-done');
  btnCancel.hidden = true;

  if (justCleanedInfo) {
    orb.classList.add('state-done');
    eyebrow.textContent = '清理完成';
    value.textContent = justCleanedInfo.freedText;
    sub.textContent = '已安全释放';
    title.textContent = `太棒了！已为你的 Mac 释放 ${justCleanedInfo.freedText}`;
    desc.textContent = '缓存与临时垃圾已经清理完毕。你的照片、文档和重要应用数据均完好无损。';
    btnStartScan.hidden = true;
    btnRunClean.hidden = true;
    btnRescan.hidden = false;
    btnRescan.textContent = '重新体检扫描';
    detailsWrap.hidden = true;
    $('detailsPanel').hidden = true;
    navBadge.hidden = true;
    return;
  }

  if (report && report.stale) {
    const s = report.lastCleanSession;
    const removedCount = s?.actions?.removed || s?.items || 0;
    orb.classList.add('state-done');
    eyebrow.textContent = '近期已清理';
    value.textContent = '状态良好';
    sub.textContent = removedCount ? `上次清理 ${removedCount} 项` : '点击可重新体检';
    title.textContent = '最近已完成过清理，Mac 很清爽';
    desc.textContent = s?.started_at
      ? `上次清理时间：${s.started_at}${removedCount ? `（已清理 ${removedCount} 项缓存）` : ''}。如需检查新产生的缓存，随时可以点击「重新体检扫描」。`
      : '如需检查新产生的缓存，随时可以点击「重新体检扫描」。';
    btnStartScan.hidden = false;
    btnStartScan.textContent = '重新体检扫描';
    btnRunClean.hidden = true;
    btnRescan.hidden = true;
    detailsWrap.hidden = true;
    $('detailsPanel').hidden = true;
    navBadge.hidden = true;
    return;
  }

  if (report && report.exists && report.totalBytes > 0) {
    orb.classList.add('state-ready');
    eyebrow.textContent = '可安全释放';
    value.textContent = report.totalFormatted;
    sub.textContent = `${report.totalItems} 项缓存`;
    title.textContent = `发现 ${report.totalFormatted} 可安全清理的缓存`;
    desc.textContent = '这些都是应用运行留下的临时缓存和软件残留。点击下方按钮即可一键清理，不会删除你的照片、文档或聊天记录。';
    btnStartScan.hidden = true;
    btnRunClean.hidden = false;
    btnRunClean.textContent = `一键安全清理（${report.totalFormatted}）`;
    btnRescan.hidden = false;
    btnRescan.textContent = '重新扫描';
    detailsWrap.hidden = false;
    $('detailsToggleLabel').textContent = `查看 ${report.categories.length} 个分类详情（看看具体要清理什么）`;
    navBadge.hidden = false;
    navBadge.textContent = report.totalFormatted;
  } else {
    eyebrow.textContent = '智能体检';
    value.textContent = '开始扫描';
    sub.textContent = '安全预览，不立即删除';
    title.textContent = '给你的 Mac 做一次轻松体检';
    desc.textContent = '点一下「开始扫描」，Mole 会先帮你找出所有可以安全清理的缓存和垃圾文件，确认后再决定是否清理。';
    btnStartScan.hidden = false;
    btnStartScan.textContent = '开始智能扫描';
    btnRunClean.hidden = true;
    btnRescan.hidden = true;
    detailsWrap.hidden = true;
    $('detailsPanel').hidden = true;
    navBadge.hidden = true;
  }
}

function setCleanBusyUI(isBusy, { label = '', subPrefix = '', startedAt = Date.now() } = {}) {
  state.busy = isBusy;
  const orb = $('heroOrbBtn');
  if (isBusy) {
    orb.classList.remove('state-ready', 'state-done');
    orb.classList.add('is-busy');
    $('orbEyebrow').textContent = '正在运行';
    $('orbValue').textContent = label || '处理中…';
    $('btnStartScan').hidden = true;
    $('btnRunClean').hidden = true;
    $('btnRescan').hidden = true;
    $('btnCancelTask').hidden = false;
    startElapsedTicker(startedAt, subPrefix || '已耗时');
  } else {
    stopElapsedTicker();
    orb.classList.remove('is-busy');
    $('btnCancelTask').hidden = true;
  }
}

function renderCategories(report) {
  const grid = $('categoryGrid');
  if (!report || !report.categories || !report.categories.length) {
    grid.innerHTML = '<div class="empty-state">暂无可展示的扫描结果</div>';
    return;
  }
  $('scanTimeLabel').textContent = report.scannedAt ? `扫描时间：${report.scannedAt}` : '';

  grid.innerHTML = report.categories.map((cat) => {
    const isExpanded = state.expandedCats.has(cat.id);
    const showAll = state.showAllCats.has(cat.id);
    const visibleItems = showAll ? cat.items : cat.items.slice(0, 10);
    const safetyCls =
      cat.safetyLevel === 'high'
        ? 'safety-high'
        : cat.safetyLevel === 'caution'
        ? 'safety-caution'
        : 'safety-medium';

    const itemsHtml = isExpanded
      ? `
        <div class="cat-items">
          ${visibleItems
            .map(
              (item) => `
              <div class="item-row ${item.protected ? 'is-protected' : ''}">
                <div class="item-info">
                  <div class="item-name">
                    <span>${escapeHtml(item.name)}</span>
                    ${item.protected ? '<span class="safety-tag safety-high">已保护</span>' : ''}
                  </div>
                  <div class="item-path" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</div>
                </div>
                <div class="item-actions">
                  <span class="item-size">${escapeHtml(item.sizeText)}</span>
                  <button class="btn btn-ghost btn-xs" data-action="reveal" data-path="${escapeHtml(item.path)}">访达查看</button>
                  ${
                    item.protected
                      ? `<button class="btn btn-ghost btn-xs" data-action="unprotect" data-path="${escapeHtml(item.path)}">取消保护</button>`
                      : `<button class="btn btn-ghost btn-xs" data-action="protect" data-path="${escapeHtml(item.path)}">保护它</button>`
                  }
                </div>
              </div>
            `
            )
            .join('')}
          ${
            cat.items.length > 10 && !showAll
              ? `<div style="padding-top:10px;text-align:center;">
                   <button class="btn btn-ghost btn-xs" data-action="show-all-cat" data-cat="${escapeHtml(cat.id)}">
                     展开其余 ${cat.items.length - 10} 项
                   </button>
                 </div>`
              : ''
          }
        </div>
      `
      : '';

    return `
      <div class="cat-card">
        <button class="cat-summary" type="button" data-action="toggle-cat" data-cat="${escapeHtml(cat.id)}">
          <div class="cat-left">
            <div class="cat-icon">${ICON_MAP[cat.icon] || '📁'}</div>
            <div>
              <div class="cat-title-row">
                <span class="cat-title">${escapeHtml(cat.title)}</span>
                <span class="safety-tag ${safetyCls}">${escapeHtml(cat.safety)}</span>
              </div>
              <div class="cat-desc">${escapeHtml(cat.desc)}</div>
            </div>
          </div>
          <div class="cat-right">
            <div class="cat-size">
              <strong>${escapeHtml(cat.sizeFormatted)}</strong>
              <span>${cat.itemCount} 项${cat.protectedCount ? ` · 已保护 ${cat.protectedCount}` : ''}</span>
            </div>
            <span class="chevron" style="${isExpanded ? 'transform:rotate(180deg)' : ''}">▾</span>
          </div>
        </button>
        ${itemsHtml}
      </div>
    `;
  }).join('');
}

function renderHistory(history) {
  const box = $('historyList');
  const sessions = history?.sessions || [];
  if (!sessions.length) {
    box.innerHTML = '<div class="empty-state">还没有清理记录，完成首次扫描或清理后会显示在这里。</div>';
    return;
  }

  const labelMap = {
    clean: '安全清理',
    'clean-dry-run': '智能体检（预览）',
    optimize: '系统提速',
    'optimize-dry-run': '提速体检',
    uninstall: '软件卸载',
    'uninstall-dry-run': '卸载残留预览',
  };

  box.innerHTML = sessions
    .slice(0, 15)
    .map((s) => {
      const isDry = String(s.command || '').includes('dry-run');
      const count = s.items || s.actions?.removed || 0;
      return `
        <div class="history-item">
          <div>
            <div style="font-weight:600;font-size:14px;">${escapeHtml(labelMap[s.command] || s.command)}</div>
            <div class="muted">${escapeHtml(s.started_at || '')} · ${count} 项</div>
          </div>
          <div style="text-align:right;">
            <strong style="color:${isDry ? 'var(--primary)' : 'var(--green-dark)'};">${escapeHtml(s.size && s.size !== '0B' ? s.size : `${count} 项`)}</strong>
          </div>
        </div>
      `;
    })
    .join('');
}

async function loadOverview() {
  const res = await fetch('/api/overview', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  state.overview = data;
  state.report = data.report;

  $('moleVersionText').textContent = data.mole.installed
    ? `Mole v${data.mole.version}`
    : '未检测到 Mole CLI';
  setConnPill('已连接 · 就绪');

  renderDisk(data.disk);
  $('totalFreedStat').textContent = data.history.totalFreedFormatted || '0 B';
  renderCategories(data.report);
  renderHistory(data.history);

  if (data.activeTask && data.activeTask.status === 'running') {
    attachToTask(data.activeTask);
    return;
  }

  if (data.lastCleanResult && data.lastCleanResult.freedDelta > 0 && (!data.report || !data.report.exists)) {
    renderHeroFromReport(null, { freedText: data.lastCleanResult.freedDeltaFormatted });
    return;
  }

  renderHeroFromReport(data.report);
}

async function loadWhitelist() {
  const res = await fetch('/api/whitelist', { cache: 'no-store' });
  const data = await res.json();
  const box = $('whitelistList');
  if (!data.entries || !data.entries.length) {
    box.innerHTML = '<div class="empty-state">目前还没有自定义保护项，你可以在「智能清理 → 查看分类详情」里一键添加。</div>';
    return;
  }
  box.innerHTML = data.entries
    .map(
      (p) => `
      <div class="whitelist-item">
        <span class="whitelist-path">${escapeHtml(p)}</span>
        <button class="btn btn-ghost btn-xs" data-action="remove-wl" data-path="${escapeHtml(p)}">移除</button>
      </div>
    `
    )
    .join('');
}

async function loadApps(refresh = false) {
  $('appList').innerHTML = '<div class="empty-state">正在读取已安装软件列表，请稍候…</div>';
  const res = await fetch(`/api/apps${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
  const data = await res.json();
  state.apps = data.apps || [];
  state.appsLoaded = true;
  renderApps($('appSearchInput').value);
}

function renderApps(keyword = '') {
  const q = keyword.trim().toLowerCase();
  const list = state.apps.filter(
    (a) => !q || a.name.toLowerCase().includes(q) || (a.cliName || '').toLowerCase().includes(q)
  );
  const box = $('appList');
  if (!list.length) {
    box.innerHTML = '<div class="empty-state">没有找到匹配的软件</div>';
    return;
  }
  box.innerHTML = list
    .map(
      (a) => `
      <div class="app-row">
        <div class="app-main">
          <div class="app-avatar">${escapeHtml((a.name || '?')[0].toUpperCase())}</div>
          <div>
            <div class="app-name">${escapeHtml(a.name)}</div>
            <div class="app-sub">${escapeHtml(a.location)} · ${escapeHtml(a.source || 'App')}</div>
          </div>
        </div>
        <div class="item-actions">
          <button class="btn btn-ghost btn-xs" data-action="uninstall-preview" data-app="${escapeHtml(a.cliName)}" data-label="${escapeHtml(a.name)}">预览残留</button>
          <button class="btn btn-danger-soft btn-xs" data-action="uninstall-run" data-app="${escapeHtml(a.cliName)}" data-label="${escapeHtml(a.name)}">移入废纸篓卸载</button>
        </div>
      </div>
    `
    )
    .join('');
}

// 统一任务执行器（POST 启动 + 800ms 增量轮询，100% 稳定不断线）
async function startTask({ mode, app = '', appLabel = '' }) {
  try {
    const res = await fetch('/api/tasks/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, app, appLabel }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '无法启动任务，请稍后重试');
      return;
    }
    attachToTask(data.task);
  } catch (err) {
    setConnPill('连接失败 · 点击刷新重试');
    showToast(`无法连接本地服务：${err.message}`);
  }
}

function attachToTask(task) {
  stopPolling();
  state.busy = true;
  state.activeTaskId = task.id;
  state.activeTaskMode = task.mode;
  state.logCursor = 0;

  setConnPill(`运行中 · ${task.command}`);

  if (task.mode === 'clean-preview') {
    setCleanBusyUI(true, { label: '扫描中…', subPrefix: '体检中', startedAt: task.startedAt });
    $('heroTitle').textContent = '正在为你的 Mac 做深度体检…';
    $('heroDesc').textContent = task.stageText || '正在检查缓存与残留文件，通常需要 30~90 秒，请稍候。';
  } else if (task.mode === 'clean-run') {
    setCleanBusyUI(true, { label: '清理中…', subPrefix: '清理中', startedAt: task.startedAt });
    $('heroTitle').textContent = '正在安全清理缓存文件…';
    $('heroDesc').textContent = task.stageText || 'Mole 正在逐项清理无用缓存，通常需要 1~3 分钟。';
  } else if (task.mode === 'optimize-preview' || task.mode === 'optimize-run') {
    const out = $('optimizeOutput');
    out.hidden = false;
    out.textContent = task.mode === 'optimize-preview' ? '正在体检系统可优化项…\n' : '正在执行系统提速与服务刷新…\n';
  } else if (task.mode === 'uninstall-preview' || task.mode === 'uninstall-run') {
    const out = $('uninstallOutput');
    out.hidden = false;
    out.textContent =
      task.mode === 'uninstall-preview'
        ? `正在扫描「${task.appLabel || task.app}」及残留文件（预览，不删除）…\n`
        : `正在安全卸载「${task.appLabel || task.app}」并移入废纸篓…\n`;
  }

  consumeTaskSnapshot(task);
  if (task.status === 'running') {
    scheduleNextPoll();
  }
}

function consumeTaskSnapshot(task) {
  if (Array.isArray(task.newLogs) && task.newLogs.length) {
    for (const line of task.newLogs) {
      appendLog(line);
      if (task.mode === 'optimize-preview' || task.mode === 'optimize-run') {
        const out = $('optimizeOutput');
        out.textContent += `${line}\n`;
        out.scrollTop = out.scrollHeight;
      } else if (task.mode === 'uninstall-preview' || task.mode === 'uninstall-run') {
        const out = $('uninstallOutput');
        out.textContent += `${line}\n`;
        out.scrollTop = out.scrollHeight;
      }
    }
    state.logCursor = task.nextSince;
  }

  if (task.mode === 'clean-preview' || task.mode === 'clean-run') {
    const countText = task.progressCount ? `（已处理 ${task.progressCount} 步）` : '';
    $('heroDesc').textContent = `${task.stageText || ''}${countText}`;
    if (task.detailLine) {
      $('heroFootnote').textContent = `当前进度：${task.detailLine}`;
    }
  }

  if (task.status !== 'running') {
    finishTask(task);
  }
}

function scheduleNextPoll() {
  stopPolling();
  state.pollTimer = setTimeout(async () => {
    try {
      const url = `/api/tasks/status?id=${encodeURIComponent(state.activeTaskId || '')}&since=${state.logCursor}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.hasTask || !data.task) {
        state.busy = false;
        setCleanBusyUI(false);
        setConnPill('已连接 · 就绪');
        await loadOverview();
        return;
      }
      consumeTaskSnapshot(data.task);
      if (data.task.status === 'running') {
        scheduleNextPoll();
      }
    } catch {
      // 网络偶发抖动时自动重试，绝不直接判死“断开”
      setConnPill('重连中…');
      scheduleNextPoll();
    }
  }, 800);
}

async function finishTask(task) {
  stopPolling();
  state.busy = false;
  state.activeTaskId = null;
  setCleanBusyUI(false);
  $('heroFootnote').textContent = '安全提示：清理仅针对用户级缓存与临时文件，无需输入管理员密码。';
  setConnPill(task.status === 'error' ? '已完成（有提示）' : '已连接 · 已完成');

  const payload = task.result || {};
  if (payload.disk) renderDisk(payload.disk);
  if (payload.history) {
    $('totalFreedStat').textContent = payload.history.totalFreedFormatted || '0 B';
    renderHistory(payload.history);
  }

  if (task.status === 'cancelled') {
    await loadOverview();
    showToast('已停止当前操作');
    return;
  }

  if (task.mode === 'clean-preview') {
    if (payload.report) {
      state.report = payload.report;
      renderHeroFromReport(payload.report);
      renderCategories(payload.report);
      showToast(`体检完成，发现 ${payload.report.totalFormatted} 可安全清理`);
    } else {
      await loadOverview();
    }
  } else if (task.mode === 'clean-run') {
    const freedText =
      payload.freedDelta > 0
        ? payload.freedDeltaFormatted
        : state.report?.totalFormatted || '缓存已清理';
    state.report = payload.report || null;
    renderHeroFromReport(null, { freedText });
    showToast(`清理完成！已释放 ${freedText}`);
  } else if (task.mode === 'optimize-preview') {
    $('optimizeOutput').textContent += '\n✅ 体检完成（未修改系统）。';
    showToast('系统提速体检完成');
  } else if (task.mode === 'optimize-run') {
    $('optimizeOutput').textContent += '\n✅ 系统提速执行完成！';
    showToast('系统提速完成');
  } else if (task.mode === 'uninstall-preview') {
    $('uninstallOutput').textContent += '\n✅ 残留扫描预览完成，未删除任何文件。';
    showToast('卸载残留预览完成');
  } else if (task.mode === 'uninstall-run') {
    if (task.needAdmin) {
      $('uninstallOutput').textContent += '\n⚠️ 该软件需要 Mac 管理员权限才能卸载。';
      openConfirmModal({
        title: `卸载「${task.appLabel || task.app}」需要管理员密码`,
        desc: '由于该软件属于系统级或 Homebrew 安装包，macOS 要求在终端输入开机密码或使用触控 ID 授权。',
        bullets: [
          '点击下方按钮会自动打开终端并帮你填好卸载命令',
          '你只需按回车并输入 Mac 开机密码即可完成卸载',
        ],
        confirmText: '在终端中继续卸载',
        onConfirm: async () => {
          await fetch('/api/open-terminal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: `mo uninstall "${task.app}"` }),
          });
          showToast('已为你打开终端，请按提示完成授权');
        },
      });
    } else if (task.status === 'error') {
      $('uninstallOutput').textContent += '\n⚠️ 卸载未能完成，请查看上方日志详情。';
      showToast('卸载未完成，请查看下方详情');
    } else {
      $('uninstallOutput').textContent += `\n✅ 「${task.appLabel || task.app}」已安全移入废纸篓！`;
      if (payload.apps) {
        state.apps = payload.apps;
        renderApps($('appSearchInput').value);
      }
      showToast(`「${task.appLabel || task.app}」已安全卸载到废纸篓`);
    }
  }
}

function openConfirmModal({ title, desc, bullets, confirmText, onConfirm }) {
  $('modalTitle').textContent = title;
  $('modalDesc').textContent = desc;
  $('modalBullets').innerHTML = bullets.map((b) => `<div>• ${escapeHtml(b)}</div>`).join('');
  $('btnModalConfirm').textContent = confirmText || '确认';
  state.modalConfirmAction = onConfirm;
  $('confirmModal').hidden = false;
}

function closeConfirmModal() {
  $('confirmModal').hidden = true;
  state.modalConfirmAction = null;
}

// 绑定导航切换
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.view;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    if (view === 'uninstall' && !state.appsLoaded) loadApps(false);
    if (view === 'history') {
      loadOverview();
      loadWhitelist();
    }
  });
});

// 首页主按钮
$('heroOrbBtn').addEventListener('click', () => {
  if (state.busy) return;
  if (state.report && state.report.exists && state.report.totalBytes > 0) {
    $('btnRunClean').click();
  } else {
    startTask({ mode: 'clean-preview' });
  }
});

$('btnStartScan').addEventListener('click', () => startTask({ mode: 'clean-preview' }));
$('btnRescan').addEventListener('click', () => startTask({ mode: 'clean-preview' }));

$('btnRunClean').addEventListener('click', () => {
  const sizeText = state.report?.totalFormatted || '缓存';
  const count = state.report?.totalItems || 0;
  openConfirmModal({
    title: `确认安全清理 ${sizeText}？`,
    desc: `即将清理 ${count} 项系统与软件缓存，缓存较多时大约需要 1~3 分钟，全程自动执行。`,
    bullets: [
      '仅清理临时缓存、日志和已卸载软件残留',
      '绝不会删除你的照片、文档、桌面文件或聊天记录',
      '你加入保护名单的路径将被自动跳过',
    ],
    confirmText: '立即安全清理',
    onConfirm: () => startTask({ mode: 'clean-run' }),
  });
});

$('btnCancelTask').addEventListener('click', async () => {
  await fetch('/api/tasks/cancel', { method: 'POST' });
  showToast('正在停止当前任务…');
});

// 第 2 层：展开/折叠分类详情
$('btnToggleDetails').addEventListener('click', () => {
  state.detailsOpen = !state.detailsOpen;
  $('btnToggleDetails').setAttribute('aria-expanded', String(state.detailsOpen));
  $('detailsPanel').hidden = !state.detailsOpen;
});

// 分类卡片与条目事件委托
$('categoryGrid').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'toggle-cat') {
    const id = btn.dataset.cat;
    if (state.expandedCats.has(id)) state.expandedCats.delete(id);
    else state.expandedCats.add(id);
    renderCategories(state.report);
  } else if (action === 'show-all-cat') {
    state.showAllCats.add(btn.dataset.cat);
    renderCategories(state.report);
  } else if (action === 'reveal') {
    const res = await fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: btn.dataset.path }),
    });
    if (res.ok) showToast('已在访达中为你定位该文件');
    else showToast('该文件可能已被清理或移动');
  } else if (action === 'protect') {
    const res = await fetch('/api/whitelist/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: btn.dataset.path }),
    });
    const data = await res.json();
    if (data.report) {
      state.report = data.report;
      renderHeroFromReport(data.report);
      renderCategories(data.report);
    }
    showToast('已加入保护名单，清理时将自动跳过');
  } else if (action === 'unprotect') {
    const res = await fetch('/api/whitelist/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: btn.dataset.path }),
    });
    const data = await res.json();
    if (data.report) {
      state.report = data.report;
      renderHeroFromReport(data.report);
      renderCategories(data.report);
    }
    showToast('已从保护名单移除');
  }
});

// 系统提速
$('btnOptPreview').addEventListener('click', () => startTask({ mode: 'optimize-preview' }));
$('btnOptRun').addEventListener('click', () => {
  openConfirmModal({
    title: '确认执行系统提速？',
    desc: '将刷新 DNS 缓存、快速预览、图标缓存等安全维护项，不会删除任何个人文件。',
    bullets: ['提升系统响应流畅度', '无需手动输入命令，几秒钟内完成'],
    confirmText: '开始提速',
    onConfirm: () => startTask({ mode: 'optimize-run' }),
  });
});

// 软件安全卸载
$('appSearchInput').addEventListener('input', (e) => renderApps(e.target.value));
$('btnRefreshApps').addEventListener('click', () => loadApps(true));

$('appList').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const app = btn.dataset.app;
  const label = btn.dataset.label;

  if (btn.dataset.action === 'uninstall-preview') {
    startTask({ mode: 'uninstall-preview', app, appLabel: label });
  } else if (btn.dataset.action === 'uninstall-run') {
    openConfirmModal({
      title: `确认卸载「${label}」？`,
      desc: 'Mole 会将该软件本体和相关隐藏残留一起移入 macOS 废纸篓。',
      bullets: ['安全模式：文件会先进入废纸篓，反悔可随时恢复', '清理更彻底，不留无用配置垃圾'],
      confirmText: '移入废纸篓卸载',
      onConfirm: () => startTask({ mode: 'uninstall-run', app, appLabel: label }),
    });
  }
});

// 白名单管理
$('btnAddWhitelist').addEventListener('click', async () => {
  const input = $('whitelistInput');
  const val = input.value.trim();
  if (!val) return showToast('请输入需要保护的完整路径');
  const res = await fetch('/api/whitelist/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: val }),
  });
  if (!res.ok) {
    const err = await res.json();
    return showToast(err.error || '添加失败');
  }
  input.value = '';
  await loadWhitelist();
  await loadOverview();
  showToast('已添加到保护名单');
});

$('whitelistList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action="remove-wl"]');
  if (!btn) return;
  await fetch('/api/whitelist/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: btn.dataset.path }),
  });
  await loadWhitelist();
  await loadOverview();
  showToast('已移除该保护项');
});

// 第 3 层：日志抽屉折叠
$('btnToggleLog').addEventListener('click', () => {
  const body = $('logDrawerBody');
  const open = body.hidden;
  body.hidden = !open;
  $('btnToggleLog').setAttribute('aria-expanded', String(open));
});

$('btnClearLog').addEventListener('click', () => {
  $('logTerminal').textContent = '日志已清空。';
});

// 弹窗
$('btnModalCancel').addEventListener('click', closeConfirmModal);
$('confirmModal').addEventListener('click', (e) => {
  if (e.target === $('confirmModal')) closeConfirmModal();
});
$('btnModalConfirm').addEventListener('click', () => {
  const fn = state.modalConfirmAction;
  closeConfirmModal();
  fn?.();
});

// 初始化
loadOverview().catch(() => {
  setConnPill('未连接');
  showToast('无法连接到本地 Mole 助手服务，请按 Command+R 重试');
});
