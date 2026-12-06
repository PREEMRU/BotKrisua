export interface Settings {
  searchUrl: string;
  query: string;
  salary: number;
  remote: boolean;
  resume: string;
  letter: string;
  interval: number;
  dailyLimit: number;
  preview: boolean;
}

export const defaults: Settings = {
  searchUrl: '', query: '', salary: 0, remote: false, resume: '', letter: '',
  interval: 5, dailyLimit: 10, preview: true,
};

export type VacancyStatus = 'queued' | 'attempt' | 'sent' | 'already' | 'skipped' | 'review';
export interface Vacancy {
  id: string;
  title: string;
  employer: string;
  url: string;
}
export interface Entry extends Vacancy {
  status: VacancyStatus;
  firstSeen: string;
  updated: string;
  note: string;
  attemptDay?: string;
}
export type Action = 'continue' | 'skip' | 'show';
export interface Attention {
  kind: 'login' | 'captcha' | 'form' | 'review';
  title: string;
  description: string;
  vacancyId?: string;
}
export interface Dashboard {
  settings: Settings;
  phase: 'idle' | 'searching' | 'applying' | 'waiting' | 'attention' | 'stopping' | 'error';
  message: string;
  attention: Attention | null;
  browserOpen: boolean;
  counts: Record<VacancyStatus, number>;
  today: number;
  entries: Entry[];
}

export function hhUrl(value: string, base = 'https://hh.ru'): URL {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(url.hostname === 'hh.ru' || url.hostname.endsWith('.hh.ru'))) {
    throw new Error('Нужна HTTPS-ссылка на hh.ru.');
  }
  return url;
}

export function searchUrl(settings: Settings): URL {
  if (settings.searchUrl) {
    const url = hhUrl(settings.searchUrl);
    if (!/^\/search\/vacancy\/?$/.test(url.pathname)) {
      throw new Error('Вставьте ссылку на страницу результатов поиска вакансий hh.ru.');
    }
    url.searchParams.delete('page');
    return url;
  }
  if (!settings.query.trim()) throw new Error('Укажите ключевые слова или ссылку на поиск hh.ru.');
  const url = new URL('https://hh.ru/search/vacancy');
  url.searchParams.set('text', settings.query.trim());
  url.searchParams.set('order_by', 'publication_time');
  if (settings.salary) {
    url.searchParams.set('salary', String(settings.salary));
    url.searchParams.set('only_with_salary', 'true');
  }
  if (settings.remote) url.searchParams.set('work_format', 'REMOTE');
  return url;
}

export function parseSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') throw new Error('Некорректные настройки.');
  const data = raw as Record<string, unknown>;
  function str(key: string, max: number) {
    const value = data[key];
    if (typeof value !== 'string' || value.length > max) throw new Error('Проверьте длину полей.');
    return value.trim();
  }
  function integer(key: string, min: number, max: number, label: string) {
    const value = data[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${label}: укажите целое число от ${min} до ${max}.`);
    }
    return value;
  }
  const settings: Settings = {
    searchUrl: str('searchUrl', 4096), query: str('query', 300),
    salary: integer('salary', 0, 100000000, 'Зарплата'), remote: data.remote === true,
    resume: str('resume', 300), letter: str('letter', 3000),
    interval: integer('interval', 1, 120, 'Интервал'),
    dailyLimit: integer('dailyLimit', 1, 200, 'Лимит'), preview: data.preview !== false,
  };
  if (settings.searchUrl) searchUrl(settings);
  return settings;
}

export function localDay(date = new Date()): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}
