const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { chromium } = require('playwright');
const { HhBrowser } = require('../dist/hh');
const { Store } = require('../dist/store');
const { defaults, searchUrl } = require('../dist/model');

const vacancy = { id: '4711', url: 'https://hh.ru/vacancy/4711', title: 'DevOps', employer: 'Тест' };
const apply = '<button data-qa="vacancy-response-link-top">Откликнуться</button>';

test('очередь сохраняется и не начинает повторно вакансии при новом поиске', () => {
  const directory = mkdtempSync(join(tmpdir(), 'botkrisua-store-'));
  try {
    let store = new Store(directory);
    store.discover([vacancy, vacancy]);
    store.update(vacancy.id, 'attempt', 'Проверка отправки');
    store = new Store(directory);
    store.discover([vacancy]);
    assert.equal(store.entry(vacancy.id).status, 'attempt');
    assert.equal(store.today(), 1);
    store.update(vacancy.id, 'sent', 'Отправлено');
    store.discover([vacancy]);
    assert.equal(store.entry(vacancy.id).status, 'sent');
    assert.equal(store.summary().entries.length, 1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('поиск сохраняет фильтры ссылки и начинает с первой страницы', () => {
  const url = searchUrl({ ...defaults, searchUrl: 'https://spb.hh.ru/search/vacancy?area=2&text=linux&page=4' });
  assert.equal(url.host, 'spb.hh.ru');
  assert.equal(url.searchParams.get('area'), '2');
  assert.equal(url.searchParams.has('page'), false);
  assert.throws(() => searchUrl({ ...defaults, searchUrl: 'https://hh.ru.example.com/search/vacancy' }));
});

test('в браузере работают поиск, отклик, ручная капча и анкета', async t => {
  const context = await chromium.launch({ headless: true });
  t.after(() => context.close());
  const page = await context.newPage();
  const hh = new HhBrowser('', () => {});
  hh.window = async () => page;
  const check = () => {};
  const neverAssist = async () => { throw new Error('Вмешательство не ожидалось.'); };
  let requests = 0;
  let html = '';
  await page.route('https://hh.ru/**', route => {
    requests++;
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
  });

  html = `<article data-qa="vacancy-serp__vacancy"><a data-qa="serp-item__title" href="/vacancy/4711?query=linux">DevOps</a>
    <span data-qa="vacancy-serp__vacancy-employer-text">Тест</span></article>
    <a data-qa="pager-next" href="/search/vacancy?text=linux&page=1">Дальше</a>`;
  const result = await hh.search('https://hh.ru/search/vacancy?text=linux', neverAssist, check);
  assert.deepEqual(result.vacancies, [vacancy]);
  assert.match(result.next, /page=1/);

  let started = 0;
  html = `${apply}<script>document.querySelector('button').onclick = () => document.body.innerHTML = '<p>Отклик отправлен</p>';</script>`;
  const sent = await hh.apply(vacancy, defaults, neverAssist, check, () => { started++; });
  assert.equal(sent.status, 'sent');
  assert.equal(started, 1);

  html = '<p>Вы уже откликнулись</p>';
  const duplicate = await hh.apply(vacancy, defaults, neverAssist, check, () => { started++; });
  assert.equal(duplicate.status, 'already');
  assert.equal(started, 1);

  html = `<input data-qa="captcha-input" /><button id="solve">Решить вручную</button>
    <template>${apply}</template><script>
    document.querySelector('#solve').onclick = () => {
      const button = document.querySelector('template').content.cloneNode(true);
      document.body.replaceChildren(button);
      document.querySelector('button').onclick = () => {
        document.body.innerHTML = '<div role="dialog"><form><label>Ваш опыт <input name="experience" required></label><button>Отправить</button></form></div>';
        document.querySelector('form').onsubmit = event => {
          event.preventDefault();
          if (event.target.elements.experience.value === 'Linux') document.body.innerHTML = '<p>Отклик отправлен</p>';
        };
      };
    };</script>`;
  const assistance = [];
  const answered = await hh.apply(vacancy, defaults, async request => {
    assistance.push(request.kind);
    if (request.kind === 'captcha') {
      assert.equal(started, 1);
      await page.getByRole('button', { name: 'Решить вручную' }).click();
    } else {
      await page.getByLabel('Ваш опыт').fill('Linux');
    }
    return 'continue';
  }, check, () => { started++; });
  assert.equal(answered.status, 'sent');
  assert.equal(started, 2);
  assert.deepEqual(assistance, ['captcha', 'form']);
  assert.equal(requests, 4);
});
