const $ = id => document.getElementById(id);
const KEY = 'drawoff-admin-key';
let request = 0;

const percent = (part, whole) => `${Math.round(100 * part / whole)}%`;
const COLUMNS = [
  ['Visitors', row => [row.visitors]],
  ['Played', row => [row.players, percent(row.players, row.visitors)]],
  ['Rounds', row => [row.rounds]],
  ['Came back', row => [row.returned]],
  ['3-day return', row => row.settledPlayers
    ? [percent(row.settledReturned, row.settledPlayers), `${row.settledReturned} of ${row.settledPlayers}`]
    : ['–', 'too early']],
];

// Channel names come from visitors' links, so everything is set as text.
function cell(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function show(target, rows, names, empty) {
  if (!rows.length) { target.replaceChildren(cell('p', empty)); return; }
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const [title] of names) head.append(cell('th', title, 'text'));
  for (const [title] of COLUMNS) head.append(cell('th', title));
  const body = table.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    for (const [, field] of names) line.append(cell('td', row[field], 'text'));
    for (const [, values] of COLUMNS) {
      const [main, detail] = values(row);
      const td = cell('td', main);
      if (detail !== undefined) td.append(cell('small', detail));
      line.append(td);
    }
  }
  target.replaceChildren(table);
}

function askForKey(message) {
  localStorage.removeItem(KEY);
  $('status').textContent = message;
  $('login').hidden = false;
  $('report').hidden = $('range').hidden = true;
  $('key').focus();
}

async function load() {
  const key = localStorage.getItem(KEY);
  if (!key) return askForKey('');
  const current = ++request;
  $('status').textContent = 'Loading…';
  try {
    const response = await fetch(`/api/channels?days=${$('days').value}`, { headers: { Authorization: `Bearer ${key}` } });
    if (current !== request) return;
    if (response.status === 401) return askForKey('That key was not accepted.');
    if (response.status === 503) return askForKey('Set ADMIN_KEY (16 characters or more) on the server, then restart it.');
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    if (current !== request) return;
    show($('channels'), data.channels, [['Channel', 'source']], 'No visitors in this period.');
    show($('campaigns'), data.campaigns, [['Channel', 'source'], ['Campaign', 'campaign']], 'No tagged campaigns in this period. Add a campaign to a link below to compare posts.');
    $('status').textContent = '';
    $('login').hidden = true;
    $('report').hidden = $('range').hidden = false;
  } catch {
    if (current === request) $('status').textContent = 'The report didn’t load. Refresh to try again.';
  }
}

function makeLink() {
  const url = new URL('/', location.origin);
  const clean = id => $(id).value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (clean('ref')) url.searchParams.set('ref', clean('ref'));
  if (clean('campaign')) url.searchParams.set('c', clean('campaign'));
  $('url').value = url.href;
}

$('login').addEventListener('submit', event => {
  event.preventDefault();
  localStorage.setItem(KEY, $('key').value.trim());
  $('key').value = '';
  load();
});
$('days').addEventListener('change', load);
$('maker').addEventListener('input', makeLink);
$('maker').addEventListener('submit', async event => {
  event.preventDefault();
  try { await navigator.clipboard.writeText($('url').value); $('copy').textContent = 'Copied'; }
  catch { $('url').select(); }
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1800);
});
makeLink();
load();
