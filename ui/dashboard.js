'use strict';

const $ = id => document.getElementById(id);
const form = $('settings');
const app = window.dashboard;
const filterButtons = [...document.querySelectorAll('[data-filter]')];
const phaseNames = {
  idle: 'Ожидание запуска', searching: 'Поиск вакансий', applying: 'Отклик',
  waiting: 'Ожидание проверки', attention: 'Нужно ваше действие',
  stopping: 'Остановка', error: 'Поиск остановлен',
};
const statusNames = {
  queued: 'В очереди', attempt: 'Проверить', sent: 'Отправлен',
  already: 'Уже откликались', skipped: 'Пропущен', review: 'Проверить',
};
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
let state;
let filter = 'all';
let pending = false;
let active = false;
let entriesSignature;

function mode() {
  $('quick-filters').disabled = form.elements.searchUrl.value.trim().length > 0;
  $('start').textContent = form.elements.preview.checked ? 'Запустить поиск' : 'Запустить автоотклики';
}

function initForm(settings) {
  for (const [name, value] of Object.entries(settings)) {
    const field = form.elements.namedItem(name);
    if (typeof value === 'boolean') field.checked = value;
    else field.value = value || (name === 'salary' ? '' : value);
  }
  mode();
}

function review(entry) {
  return entry.status === 'review' || entry.status === 'attempt';
}

function renderEntries() {
  const count = Object.values(state.counts).reduce((sum, value) => sum + value, 0);
  const reviewCount = state.counts.review + state.counts.attempt;
  const counts = { all: count, review: reviewCount, sent: state.counts.sent };
  $('total').textContent = `Всего: ${count}`;
  for (const button of filterButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
    button.querySelector('span').textContent = counts[button.dataset.filter];
  }
  const visible = filter === 'all' ? state.entries : filter === 'review'
    ? state.entries.filter(review) : state.entries.filter(entry => entry.status === 'sent');
  const signature = JSON.stringify([visible, active, filter, count]);
  if (signature === entriesSignature) return;
  entriesSignature = signature;
  $('empty').hidden = visible.length > 0;
  $('entries').hidden = !visible.length;
  $('history-cap').hidden = count <= state.entries.length;
  const emptyTitle = filter === 'review' ? 'Проверять пока нечего'
    : filter === 'sent' ? 'Нет подтверждённых откликов' : 'Вакансий пока нет';
  $('empty').querySelector('h3').textContent = emptyTitle;
  $('empty').querySelector('p').textContent = filter === 'all'
    ? 'Подходящие вакансии появятся здесь после запуска поиска.'
    : count > state.entries.length ? 'Проверены последние 250 записей журнала.' : '';
  const rows = document.createDocumentFragment();
  for (const entry of visible) {
    const row = $('entry-template').content.cloneNode(true);
    const title = row.querySelector('.vacancy-title');
    title.textContent = entry.title;
    title.disabled = active;
    title.addEventListener('click', () => perform(() => app.vacancy(entry.id)));
    row.querySelector('.employer').textContent = entry.employer;
    row.querySelector('.detail').textContent = entry.note;
    const status = row.querySelector('.entry-status');
    status.textContent = statusNames[entry.status];
    status.dataset.state = entry.status;
    const time = row.querySelector('time');
    time.dateTime = entry.updated;
    time.textContent = dateFormat.format(new Date(entry.updated));
    rows.append(row);
  }
  $('entries').replaceChildren(rows);
}

function show(next) {
  if (!state) initForm(next.settings);
  state = next;
  active = !['idle', 'error'].includes(next.phase);
  $('fields').disabled = active;
  $('start').hidden = active;
  $('stop').hidden = !active;
  $('stop').disabled = next.phase === 'stopping' || pending;
  $('start').disabled = pending;
  $('browser').disabled = pending;
  $('browser').textContent = next.browserOpen ? 'Открыть браузер' : 'Войти на hh.ru';
  $('browser-status').dataset.open = next.browserOpen;
  $('browser-status').textContent = next.browserOpen ? 'Окно hh.ru открыто' : 'Браузер закрыт';
  $('phase').dataset.phase = next.phase;
  $('phase').textContent = phaseNames[next.phase];
  $('message').textContent = next.message;
  $('limit').textContent = `${next.today} / ${next.settings.dailyLimit} сегодня`;
  $('assist').hidden = !next.attention;
  if (next.attention) {
    $('assist-title').textContent = next.attention.title;
    $('assist-description').textContent = next.attention.description;
    $('skip').hidden = !next.attention.vacancyId;
  }
  for (const id of ['continue', 'show', 'skip']) $(id).disabled = pending;
  renderEntries();
}

function errorMessage(error) {
  $('error').textContent = String(error.message ?? error).replace(/^Error invoking remote method '[^']+': Error: /, '').split('\n')[0];
  $('error').hidden = false;
}

async function perform(action) {
  if (pending) return;
  pending = true;
  $('error').hidden = true;
  if (state) show(state);
  try { await action(); } catch (error) { errorMessage(error); }
  finally {
    pending = false;
    if (state) show(state);
  }
}

form.addEventListener('input', mode);
form.addEventListener('submit', event => {
  event.preventDefault();
  const values = form.elements;
  const settings = {
    searchUrl: values.searchUrl.value.trim(), query: values.query.value.trim(),
    salary: Number(values.salary.value), remote: values.remote.checked, resume: values.resume.value,
    letter: values.letter.value, interval: Number(values.interval.value),
    dailyLimit: Number(values.dailyLimit.value), preview: values.preview.checked,
  };
  void perform(() => app.start(settings));
});
$('stop').addEventListener('click', () => perform(() => app.stop()));
$('browser').addEventListener('click', () => perform(() => state?.browserOpen ? app.show() : app.login()));
for (const id of ['continue', 'show', 'skip']) $(id).addEventListener('click', () => perform(() => app.respond(id)));
for (const button of filterButtons) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    if (state) renderEntries();
  });
}

app.onChange(show);
app.state().then(initial => { if (!state) show(initial); }).catch(errorMessage);
