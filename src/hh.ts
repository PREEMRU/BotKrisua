import { existsSync } from 'node:fs';
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright';
import { hhUrl, type Attention, type Settings, type Vacancy } from './model';

type Decision = 'continue' | 'skip';
type Assist = (attention: Attention) => Promise<Decision>;
type Outcome = { status: 'sent' | 'already' | 'skipped' | 'review'; note: string };
type Submit = { button: Locator; key: string };

const resumeUrl = 'https://hh.ru/applicant/resumes';
const confirmation = /^(Отклик отправлен[.!]?|Вы уже откликнулись[.!]?|Вы\s+откликнулись[.!]?|Вы уже откликались на эту вакансию[.!]?)$/i;
const sendText = /^(Отправить( отклик| ответы| анкету)?|Откликнуться)$/i;

async function visible(locator: Locator): Promise<Locator | undefined> {
  for (const candidate of await locator.all()) {
    if (await candidate.isVisible()) return candidate;
  }
}

async function uniqueVisible(locator: Locator): Promise<Locator | undefined> {
  const available: Locator[] = [];
  for (const candidate of await locator.all()) {
    if (await candidate.isVisible()) available.push(candidate);
  }
  return available.length === 1 ? available[0] : undefined;
}

export class HhBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private launching?: Promise<Page>;

  constructor(private readonly profile: string, private readonly changed: () => void) {}

  get isOpen() { return Boolean(this.context); }

  async window(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    if (this.launching) return this.launching;
    this.launching = this.openWindow().finally(() => { this.launching = undefined; });
    return this.launching;
  }

  private async openWindow() {
    if (!this.context) {
      this.context = await chromium.launchPersistentContext(this.profile, {
        channel: existsSync('/usr/bin/google-chrome') ? 'chrome' : undefined,
        headless: false, chromiumSandbox: true, viewport: null, locale: 'ru-RU',
      });
      this.context.setDefaultTimeout(5000);
      this.context.on('close', () => {
        this.context = undefined;
        this.page = undefined;
        this.changed();
      });
      this.changed();
    }
    this.page = this.context.pages()[0] ?? await this.context.newPage();
    return this.page;
  }

  async focus() { await (await this.window()).bringToFront(); }

  async close() {
    await this.launching?.catch(() => undefined);
    await this.context?.close();
  }

  async login() {
    await this.go(resumeUrl);
    await this.focus();
  }

  private async go(url: string) {
    const page = await this.window();
    const response = await page.goto(hhUrl(url).href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    hhUrl(page.url());
    if (response?.status() === 429) throw new Error('hh.ru ограничил частоту запросов. Запустите поиск позже.');
    if (response && response.status() >= 500) throw new Error('hh.ru временно недоступен. Запустите поиск позже.');
    return { page, status: response?.status() };
  }

  private async challenge(page: Page): Promise<Attention['kind'] | undefined> {
    const url = hhUrl(page.url());
    if (/\/(captcha|challenge)(\/|$)/i.test(url.pathname) ||
        await visible(page.locator('[data-qa="captcha-input"], input[name="captchaText"], input[name="captcha"], iframe[src*="captcha"][title]')) ||
        await visible(page.getByRole('heading', { name: /подтвердите, что вы не робот|проверка безопасности|введите код с картинки/i }))) return 'captcha';
    if (/\/(account\/login|account\/signup|auth\/applicant|login)(\/|$)/i.test(url.pathname) ||
        await visible(page.locator('[data-qa="account-login-page"], [data-qa="account-login-form"]'))) return 'login';
  }

  private prompt(kind: 'login' | 'captcha', vacancyId?: string): Attention {
    return kind === 'captcha'
      ? { kind, title: 'Проверка безопасности hh.ru', description: 'Решите капчу в браузере, затем нажмите «Продолжить».', vacancyId }
      : { kind, title: 'Войдите на hh.ru', description: 'Войдите как соискатель в окне браузера, затем нажмите «Продолжить».', vacancyId };
  }

  private async clearChallenge(page: Page, assist: Assist, check: () => void, id?: string): Promise<boolean> {
    for (;;) {
      check();
      const challenge = await this.challenge(page);
      if (challenge !== 'captcha' && challenge !== 'login') return true;
      if (await assist(this.prompt(challenge, id)) === 'skip') return false;
    }
  }

  async verifyLogin(assist: Assist, check: () => void) {
    for (;;) {
      check();
      const { page, status } = await this.go(resumeUrl);
      if (!await this.clearChallenge(page, assist, check)) throw new Error('Вход отменён.');
      const current = hhUrl(page.url());
      if ((current.pathname.startsWith('/applicant/resumes') || /^\/applicant\/profile\/me\/?$/.test(current.pathname)) && !await visible(page.locator('[data-qa~="mainmenu_loginButton"]')) &&
          !(status && status >= 400)) return;
      if (await assist(this.prompt('login')) === 'skip') throw new Error('Вход отменён.');
    }
  }

  async search(url: string, assist: Assist, check: () => void): Promise<{ vacancies: Vacancy[]; next?: string }> {
    const { page, status } = await this.go(url);
    if (!await this.clearChallenge(page, assist, check)) throw new Error('Поиск прерван.');
    if (!/^\/search\/vacancy\/?$/.test(hhUrl(page.url()).pathname)) throw new Error('Откройте страницу результатов поиска hh.ru.');
    const cards = page.locator('[data-qa="vacancy-serp__vacancy"]');
    try {
      await cards.first().or(page.locator('[data-qa="empty-vacancy-search-block"]').first())
        .first().waitFor({ state: 'visible', timeout: 8000 });
    } catch (error) {
      const challenge = await this.challenge(page);
      if (challenge === 'captcha' || challenge === 'login') {
        if (await assist(this.prompt(challenge)) === 'continue') return this.search(url, assist, check);
      }
      check();
      const reason = status && status >= 400 ? ` (HTTP ${status})` : '';
      throw new Error(`Не удалось прочитать выдачу hh.ru${reason}. Проверьте страницу в браузере.`, { cause: error });
    }
    const rows = await cards.evaluateAll(items => items.map(card => ({
      url: card.querySelector<HTMLAnchorElement>('a[data-qa="serp-item__title"]')?.href ?? '',
      title: card.querySelector('[data-qa="serp-item__title"]')?.textContent?.trim() ?? '',
      employer: card.querySelector('[data-qa="vacancy-serp__vacancy-employer-text"]')?.textContent?.trim() ?? '',
    })));
    const vacancies = rows.flatMap(row => {
      if (!row.url || !row.title) return [];
      try {
        const url = hhUrl(row.url);
        const id = /^\/vacancy\/(\d+)\/?$/.exec(url.pathname)?.[1];
        return id ? [{ ...row, id, url: url.origin + url.pathname }] : [];
      } catch { return []; }
    });
    if (rows.length && !vacancies.length) throw new Error('Изменилась разметка вакансий в поиске hh.ru.');
    const nextHref = await page.locator('a[data-qa="pager-next"]').first().getAttribute('href', { timeout: 400 }).catch(() => null);
    const next = nextHref ? hhUrl(nextHref, page.url()) : undefined;
    return { vacancies, next: next?.pathname === '/search/vacancy' ? next.href : undefined };
  }

  private async confirmed(page: Page) {
    try { hhUrl(page.url()); } catch { return; }
    return visible(page.getByText(confirmation, { exact: true })
      .or(page.locator('[data-qa="vacancy-response-success"], [data-qa="vacancy-response-link-repeated"]')));
  }

  private async formScope(page: Page): Promise<Locator | undefined> {
    return await uniqueVisible(page.locator('[data-qa="vacancy-response-popup"]'))
      ?? await uniqueVisible(page.getByRole('dialog'))
      ?? await uniqueVisible(page.locator('form').filter({ has: page.getByRole('button', { name: sendText, exact: true }) }));
  }

  private async readySubmit(page: Page, id: string): Promise<Submit | undefined> {
    const url = hhUrl(page.url());
    if (url.pathname !== `/vacancy/${id}` &&
        (!/^\/applicant\/(vacancy_response|vacancy-response)(\/|$)/.test(url.pathname) ||
            (url.searchParams.get('vacancyId') ?? url.searchParams.get('vacancy_id')) !== id)) return;
    const form = await this.formScope(page);
    if (!form) return;
    const button = await uniqueVisible(form.getByRole('button', { name: sendText, exact: true }));
    if (!button || !await button.isEnabled()) return;
    const fields = await form.locator('input:not([type=hidden]), textarea, select').evaluateAll(items =>
      items.filter(item => item.getClientRects().length > 0).map(item =>
        [item.tagName, item.getAttribute('type'), item.getAttribute('name'), item.getAttribute('data-qa')]));
    const key = JSON.stringify([url.pathname, await button.innerText(), fields]);
    return { button, key };
  }

  private async autoComplete(page: Page, vacancy: Vacancy, settings: Settings, check: () => void) {
    const form = await this.formScope(page);
    if (!form) return;
    const inputs = await form.locator('input:not([type=hidden]), textarea, select, [contenteditable=true]')
      .evaluateAll(items => items.filter(item => item.getClientRects().length > 0).map(item => ({
        type: item.getAttribute('type') ?? '',
        name: item.getAttribute('name') ?? '',
        tag: item.tagName,
      })));
    const radios = inputs.filter(input => input.type === 'radio');
    if (inputs.some(input => input.tag !== 'TEXTAREA' && input.type !== 'radio') ||
        radios.some(radio => !/resume/i.test(radio.name)) ||
        inputs.filter(input => input.tag === 'TEXTAREA').length > 1 ||
        inputs.some(input => input.tag === 'TEXTAREA' && !/^(letter|message)$/i.test(input.name))) return;
    if (radios.length) {
      const radio = settings.resume && await uniqueVisible(form.getByRole('radio', { name: settings.resume, exact: true }));
      if (!radio) return;
      await radio.check();
      if (!await radio.isChecked()) return;
    }
    const letter = await uniqueVisible(form.locator('textarea[name="letter"], textarea[name="message"]'));
    if (settings.letter) {
      if (!letter) return;
      await letter.fill(settings.letter);
    }
    if (!radios.length && !letter) return;
    const submit = await this.readySubmit(page, vacancy.id);
    if (!submit) return;
    check();
    await submit.button.click();
    return submit.key;
  }

  async apply(vacancy: Vacancy, settings: Settings, assist: Assist, check: () => void, markAttempt: () => void): Promise<Outcome> {
    const { page, status } = await this.go(vacancy.url);
    if (!await this.clearChallenge(page, assist, check, vacancy.id)) return { status: 'skipped', note: 'Пропущено вручную.' };
    check();
    if (await this.confirmed(page)) return { status: 'already', note: 'На hh.ru уже есть отклик.' };
    const apply = await visible(page.locator('[data-qa="vacancy-response-link-top"]')
      .and(page.getByRole('button', { name: 'Откликнуться', exact: true }).or(page.getByRole('link', { name: 'Откликнуться', exact: true }))));
    if (!apply) {
      if (status === 404 || status === 410 || await visible(page.getByText(/^(Вакансия в архиве|Вакансия недоступна)/i))) {
        return { status: 'skipped', note: 'Вакансия закрыта или недоступна.' };
      }
      return { status: 'review', note: 'Не найдена кнопка отклика. Проверьте вакансию в браузере.' };
    }
    if (hhUrl(page.url()).pathname !== `/vacancy/${vacancy.id}`) return { status: 'review', note: 'hh.ru открыл другую страницу.' };
    check();
    markAttempt();
    await apply.click();
    await this.waitForResponse(page);
    if (await this.confirmed(page)) return { status: 'sent', note: 'hh.ru подтвердил отправку.' };
    const submitted = new Set<string>();
    const completed = !await this.challenge(page).catch(() => 'review') && await this.autoComplete(page, vacancy, settings, check);
    if (completed) {
      submitted.add(completed);
      await this.waitForResponse(page, true);
    }
    return this.finishWithPerson(page, vacancy, assist, check, submitted);
  }

  private async waitForResponse(page: Page, confirmationOnly = false) {
    const result = page.getByText(confirmation, { exact: true })
      .or(page.locator('[data-qa="vacancy-response-success"]'));
    const target = confirmationOnly ? result : result
      .or(page.locator('[data-qa="vacancy-response-popup"], [data-qa="captcha-input"]'))
      .or(page.getByRole('dialog'));
    await target.filter({ visible: true }).first().waitFor({ timeout: 2200 }).catch(() => undefined);
  }

  private async finishWithPerson(page: Page, vacancy: Vacancy, assist: Assist, check: () => void, submitted: Set<string>): Promise<Outcome> {
    for (;;) {
      check();
      if (await this.confirmed(page)) return { status: 'sent', note: 'hh.ru подтвердил отправку.' };
      let challenge: Attention['kind'] | undefined;
      try { challenge = await this.challenge(page); } catch { /* An external form needs manual handling. */ }
      if (challenge === 'captcha' || challenge === 'login') {
        if (await assist(this.prompt(challenge, vacancy.id)) === 'skip') break;
        continue;
      }
      let submit: Submit | undefined;
      try { submit = await this.readySubmit(page, vacancy.id); } catch { /* Unrecognized form. */ }
      if (submit && submitted.has(submit.key)) submit = undefined;
      const result = await assist({
        kind: submit ? 'form' : 'review',
        vacancyId: vacancy.id,
        title: submit ? 'Заполните форму отклика' : 'Проверьте отклик в браузере',
        description: submit
          ? 'Заполните поля или выберите резюме. Нажмите «Продолжить», чтобы отправить форму.'
          : 'Завершите шаг на hh.ru, затем нажмите «Продолжить». Если форма готова, приложение нажмёт доступную кнопку отправки.',
      });
      if (result === 'skip') break;
      check();
      if (await this.confirmed(page)) return { status: 'sent', note: 'hh.ru подтвердил отправку.' };
      try {
        submit = await this.challenge(page) ? undefined : await this.readySubmit(page, vacancy.id);
      } catch { submit = undefined; }
      if (submit && !submitted.has(submit.key)) {
        check();
        submitted.add(submit.key);
        await submit.button.click();
        await this.waitForResponse(page, true);
      }
    }
    return { status: 'review', note: 'Отправка не подтверждена. Проверьте вручную.' };
  }

  async showVacancy(vacancy: Vacancy) {
    const { page } = await this.go(vacancy.url);
    await page.bringToFront();
    return page;
  }
}
