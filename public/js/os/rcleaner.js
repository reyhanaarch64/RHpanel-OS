'use strict';

const RCLEANER_LABELS = {
  apt: 'rcleaner.category_apt',
  npm: 'rcleaner.category_npm',
  'node-gyp': 'rcleaner.category_node_gyp'
};
const RCLEANER_DESCRIPTIONS = {
  apt: 'rcleaner.desc_apt',
  npm: 'rcleaner.desc_npm',
  'node-gyp': 'rcleaner.desc_node_gyp'
};
let rcleanerData = null;
let rcleanerBusy = false;
let rcleanerBusyAction = '';
let rcleanerSelected = {
  categories: new Set(),
  copilotVersions: new Set(),
  controlFileIds: new Set()
};
let rcleanerLastResults = [];

function rcleanerLabel(id) {
  return RCLEANER_LABELS[id] ? tr(RCLEANER_LABELS[id]) : id;
}

function clearRcleanerSelection() {
  rcleanerSelected = {
    categories: new Set(),
    copilotVersions: new Set(),
    controlFileIds: new Set()
  };
}

function rcleanerSelectionCount() {
  return rcleanerSelected.categories.size +
    rcleanerSelected.copilotVersions.size +
    rcleanerSelected.controlFileIds.size;
}

function rcleanerSelectionSize() {
  if (!rcleanerData) return 0;
  const categories = new Map(rcleanerData.categories.map(item => [item.id, item]));
  let total = 0;
  for (const id of rcleanerSelected.categories) {
    const item = categories.get(id);
    if (item && Number.isFinite(item.sizeBytes)) total += item.sizeBytes;
  }
  for (const item of rcleanerData.copilot.versions) {
    if (rcleanerSelected.copilotVersions.has(item.version)) total += item.sizeBytes;
  }
  return total;
}

function rcleanerOption(title, detail, size, checked, disabled, onChange) {
  const row = h('label', 'rcleaner-option' + (disabled ? ' disabled' : ''));
  const input = h('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.disabled = disabled;
  input.setAttribute('aria-label', title);
  input.onchange = () => onChange(input.checked);
  const text = h('span', 'rcleaner-option-text');
  text.append(h('span', 'rcleaner-option-title', title));
  if (detail) text.append(h('span', 'rcleaner-option-detail', detail));
  row.append(input, text);
  if (size != null) row.append(h('span', 'rcleaner-option-size', fmtSize(size)));
  return row;
}

function renderRcleanerResults(body) {
  if (!rcleanerLastResults.length) return;
  const group = h('div', 'rcleaner-results');
  group.append(h('div', 'rcleaner-results-title', tr('rcleaner.last_result')));
  rcleanerLastResults.forEach(item => {
    const row = h('div', 'rcleaner-result' + (item.ok ? ' ok' : ' failed'));
    row.append(h('span', 'ms', item.ok ? 'check_circle' : 'error'));
    row.append(h('span', null, item.ok
      ? tr('rcleaner.result_ok', { name: item.label })
      : tr('rcleaner.result_failed', { name: item.label, error: item.error })));
    group.append(row);
  });
  body.append(group);
}

function renderRcleaner() {
  const body = $('#osRcleanerBody');
  if (!body) return;
  body.textContent = '';
  body.append(
    h('div', 'os-screen-title', tr('app.rcleaner')),
    h('div', 'rcleaner-intro', tr('rcleaner.intro'))
  );

  const actions = h('div', 'rcleaner-actions');
  const busyLabel = rcleanerBusyAction === 'clean' ? tr('rcleaner.cleaning') : tr('rcleaner.scanning');
  const scan = h('button', 'rcleaner-button secondary', rcleanerBusy ? busyLabel : tr('rcleaner.scan'));
  scan.type = 'button';
  scan.disabled = rcleanerBusy;
  scan.onclick = loadRcleaner;
  const count = rcleanerSelectionCount();
  const clean = h('button', 'rcleaner-button danger', tr('rcleaner.clean_selected'));
  clean.type = 'button';
  clean.disabled = rcleanerBusy || !count;
  clean.onclick = cleanRcleanerSelection;
  actions.append(scan, clean);
  body.append(actions);

  if (rcleanerBusy && !rcleanerData) {
    body.append(h('div', 'st-note', tr('rcleaner.scanning')));
    renderRcleanerResults(body);
    return;
  }
  if (!rcleanerData) {
    body.append(h('div', 'st-note', tr('rcleaner.scan_prompt')));
    renderRcleanerResults(body);
    return;
  }

  const summary = h('div', 'rcleaner-summary', tr('rcleaner.selected_summary', {
    count,
    size: fmtSize(rcleanerSelectionSize())
  }));
  body.append(summary);

  const cacheGroup = stGroup(tr('rcleaner.cache_group'));
  rcleanerData.categories.forEach(item => {
    const label = rcleanerLabel(item.id);
    const detail = item.available
      ? tr(RCLEANER_DESCRIPTIONS[item.id]) + '\n' + item.path
      : item.path + '\n' + tr('rcleaner.unavailable') + ': ' + item.error;
    cacheGroup.card.append(rcleanerOption(
      label,
      detail,
      item.sizeBytes,
      rcleanerSelected.categories.has(item.id),
      rcleanerBusy || !item.available || !Number.isFinite(item.sizeBytes) || item.sizeBytes <= 0,
      checked => {
        if (checked) rcleanerSelected.categories.add(item.id);
        else rcleanerSelected.categories.delete(item.id);
        renderRcleaner();
      }
    ));
  });
  body.append(cacheGroup);

  const copilotGroup = stGroup(tr('rcleaner.category_copilot'));
  if (!rcleanerData.copilot.available) {
    copilotGroup.card.append(h('div', 'st-note', tr('rcleaner.unavailable') + ': ' + rcleanerData.copilot.error));
  } else {
    if (rcleanerData.copilot.latestVersion) {
      copilotGroup.card.append(h('div', 'st-note', tr('rcleaner.latest_kept', { version: rcleanerData.copilot.latestVersion })));
    }
    if (!rcleanerData.copilot.versions.length) {
      copilotGroup.card.append(h('div', 'st-note', tr('rcleaner.none_found')));
    }
  }
  if (rcleanerData.copilot.available && rcleanerData.copilot.versions.length) {
    rcleanerData.copilot.versions.forEach(item => {
      copilotGroup.card.append(rcleanerOption(
        'Copilot ' + item.version,
        tr('rcleaner.desc_copilot') + '\n' + rcleanerData.copilot.path,
        item.sizeBytes,
        rcleanerSelected.copilotVersions.has(item.version),
        rcleanerBusy || item.sizeBytes <= 0,
        checked => {
          if (checked) rcleanerSelected.copilotVersions.add(item.version);
          else rcleanerSelected.copilotVersions.delete(item.version);
          renderRcleaner();
        }
      ));
    });
  }
  body.append(copilotGroup);

  const generatedGroup = stGroup(tr('rcleaner.category_control_files'));
  if (!rcleanerData.controlFiles.length) {
    generatedGroup.card.append(h('div', 'st-note', tr('rcleaner.none_found')));
  } else {
    rcleanerData.controlFiles.forEach(item => {
      generatedGroup.card.append(rcleanerOption(
        item.displayName,
        tr('rcleaner.zero_byte_file'),
        0,
        rcleanerSelected.controlFileIds.has(item.id),
        rcleanerBusy,
        checked => {
          if (checked) rcleanerSelected.controlFileIds.add(item.id);
          else rcleanerSelected.controlFileIds.delete(item.id);
          renderRcleaner();
        }
      ));
    });
  }
  body.append(generatedGroup);
  renderRcleanerResults(body);
}

async function loadRcleaner() {
  if (rcleanerBusy) return;
  rcleanerBusy = true;
  rcleanerBusyAction = 'scan';
  rcleanerData = null;
  clearRcleanerSelection();
  renderRcleaner();
  const data = await run(() => api('GET', '/cleaner/scan'));
  rcleanerBusy = false;
  rcleanerBusyAction = '';
  if (data) rcleanerData = data;
  renderRcleaner();
}

async function cleanRcleanerSelection() {
  const count = rcleanerSelectionCount();
  if (!count) return;
  const size = fmtSize(rcleanerSelectionSize());
  const confirmed = await confirmD(
    tr('rcleaner.confirm_title'),
    tr('rcleaner.confirm_message', { count, size }),
    tr('rcleaner.clean_selected'),
    true
  );
  if (!confirmed) return;
  const labels = new Map();
  if (rcleanerData) {
    for (const item of rcleanerData.controlFiles) labels.set('control:' + item.id, item.displayName);
  }
  const payload = {
    categories: [...rcleanerSelected.categories],
    copilotVersions: [...rcleanerSelected.copilotVersions],
    controlFileIds: [...rcleanerSelected.controlFileIds],
    confirmed: true
  };
  rcleanerBusy = true;
  rcleanerBusyAction = 'clean';
  renderRcleaner();
  const result = await run(() => api('POST', '/cleaner/clean', payload));
  rcleanerBusy = false;
  rcleanerBusyAction = '';
  if (!result) { renderRcleaner(); return; }
  rcleanerLastResults = (result.results || []).map(item => {
    const label = labels.get(item.id) || (
      item.id.startsWith('copilot:') ? 'Copilot ' + item.id.slice('copilot:'.length) : rcleanerLabel(item.id)
    );
    return { ...item, label };
  });
  const failed = rcleanerLastResults.filter(item => !item.ok);
  toast(failed.length
    ? tr('rcleaner.partial', { failed: failed.length, total: rcleanerLastResults.length })
    : tr('rcleaner.completed', { count: rcleanerLastResults.length }), failed.length ? 'err' : undefined);
  await loadRcleaner();
}
