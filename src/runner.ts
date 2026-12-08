import { setTimeout as delay } from 'node:timers/promises';
import { type Action, type Attention, type Dashboard, type Settings, searchUrl } from './model';
import { HhBrowser } from './hh';
import { Store } from './store';

export class Runner {
  private phase: Dashboard['phase'] = 'idle';
  private message = 'Задайте фильтры, чтобы начать поиск.';
  private attention: Attention | null = null;
  private answer?: (value: 'continue' | 'skip') => void;
  private controller?: AbortController;
  private job?: Promise<void>;
  private opening = false;
  readonly browser: HhBrowser;

  constructor(private readonly store: Store, profile: string, private readonly changed: () => void) {
    this.browser = new HhBrowser(profile, () => {
      if (!this.browser.isOpen && this.controller && !this.controller.signal.aborted) this.stop();
      else this.changed();
    });
  }

  state(): Dashboard {
    return {
      settings: this.store.settings,
      phase: this.phase, message: this.message, attention: this.attention,
      browserOpen: this.browser.isOpen, ...this.store.summary(),
    };
  }

  private status(phase: Dashboard['phase'], message: string) {
    this.phase = phase;
    this.message = message;
    this.changed();
  }

  async login() {
    if (this.job || this.opening) return;
    this.opening = true;
    try {
      await this.browser.login();
      this.status('idle', 'Окно hh.ru открыто. Войдите как соискатель и запустите поиск.');
    } finally { this.opening = false; }
  }

  async showBrowser() {
    if (!this.browser.isOpen) return this.login();
    await this.browser.focus();
  }

  async showVacancy(id: string) {
    if (this.job || this.opening) throw new Error('Остановите поиск, чтобы открыть вакансию из журнала.');
    const vacancy = this.store.entry(id);
    if (!vacancy) throw new Error('Вакансия не найдена.');
    this.opening = true;
    try { await this.browser.showVacancy(vacancy); } finally { this.opening = false; }
  }

  start(settings: Settings) {
    if (this.job || this.opening) throw new Error('Дождитесь завершения текущего действия.');
    const initialUrl = searchUrl(settings).href;
    this.store.saveSettings(settings);
    const controller = new AbortController();
    this.controller = controller;
    this.job = Promise.resolve().then(() => this.run(settings, initialUrl, controller.signal))
      .catch((error: unknown) => {
        if (controller.signal.aborted) this.status('idle', 'Поиск остановлен.');
        else this.status('error', error instanceof Error ? error.message.split('\n')[0] : 'Не удалось продолжить поиск.');
      })
      .finally(() => {
        this.job = undefined;
        this.controller = undefined;
        this.attention = null;
        this.answer = undefined;
        this.changed();
      });
  }

  stop() {
    if (!this.controller || this.controller.signal.aborted) return;
    this.status('stopping', 'Останавливаю поиск…');
    this.controller.abort();
    this.answer?.('skip');
  }

  async shutdown() {
    this.stop();
    await this.browser.close();
    await this.job;
  }

  async respond(action: Action) {
    if (action === 'show') return this.showBrowser();
    this.answer?.(action);
  }

  private async ask(request: Attention, signal: AbortSignal): Promise<'continue' | 'skip'> {
    signal.throwIfAborted();
    this.attention = request;
    await this.browser.focus();
    signal.throwIfAborted();
    const decision = new Promise<'continue' | 'skip'>(resolve => { this.answer = resolve; });
    this.status('attention', request.title);
    try {
      const result = await decision;
      signal.throwIfAborted();
      return result;
    } finally {
      this.answer = undefined;
      this.attention = null;
    }
  }

  private async run(settings: Settings, initialUrl: string, signal: AbortSignal) {
    const check = () => signal.throwIfAborted();
    const assist = (request: Attention) => this.ask(request, signal);
    this.status('searching', 'Открываю браузер…');
    if (!settings.preview) await this.browser.verifyLogin(assist, check);
    for (;;) {
      check();
      if (!this.browser.isOpen) await this.browser.window();
      const visited = new Set<string>();
      let url: string | undefined = initialUrl;
      let pageNumber = 0;
      while (url && !visited.has(url)) {
        check();
        if (!settings.preview && this.store.today() >= settings.dailyLimit) break;
        visited.add(url);
        this.status('searching', `Читаю выдачу hh.ru · страница ${++pageNumber}`);
        const result = await this.browser.search(url, assist, check);
        check();
        this.store.discover(result.vacancies);
        this.changed();
        for (const vacancy of result.vacancies) {
          check();
          if (settings.preview || this.store.today() >= settings.dailyLimit) break;
          if (this.store.entry(vacancy.id)?.status !== 'queued') continue;
          this.status('applying', vacancy.title);
          try {
            const outcome = await this.browser.apply(vacancy, settings, assist, check, () => {
              this.store.update(vacancy.id, 'attempt', 'Проверяется подтверждение отправки.');
              this.changed();
            });
            this.store.update(vacancy.id, outcome.status, outcome.note);
          } catch (error) {
            if (this.store.entry(vacancy.id)?.status === 'attempt') {
              this.store.update(vacancy.id, 'review', 'Процесс прервался после начала отклика. Проверьте отправку на hh.ru.');
            }
            throw error;
          }
          this.changed();
          await delay(60000, undefined, { signal });
        }
        url = result.next;
      }
      const atLimit = !settings.preview && this.store.today() >= settings.dailyLimit;
      this.status('waiting', atLimit
        ? 'Достигнут дневной лимит. Поиск возобновится после полуночи.'
        : `Следующая проверка через ${settings.interval} мин.`);
      await delay(settings.interval * 60_000, undefined, { signal });
    }
  }
}
