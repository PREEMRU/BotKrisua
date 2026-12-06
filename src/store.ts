import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaults, localDay, type Dashboard, type Entry, type Settings, type Vacancy } from './model';

interface State {
  settings: Settings;
  entries: Record<string, Entry>;
}

export class Store {
  private state: State;
  private readonly path: string;

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.path = join(directory, 'state.json');
    try {
      this.state = JSON.parse(readFileSync(this.path, 'utf8')) as State;
      if (!this.state.entries || !this.state.settings) throw new Error('Повреждён журнал вакансий.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.state = { settings: defaults, entries: {} };
    }
  }

  private persist(next: State) {
    writeFileSync(this.path + '.tmp', JSON.stringify(next), { mode: 0o600, flush: true });
    renameSync(this.path + '.tmp', this.path);
    this.state = next;
  }

  get settings() { return this.state.settings; }

  saveSettings(settings: Settings) {
    this.persist({ ...this.state, settings });
  }

  discover(vacancies: Vacancy[]) {
    const entries = { ...this.state.entries };
    const now = new Date().toISOString();
    let changed = false;
    for (const vacancy of vacancies) {
      if (entries[vacancy.id]) continue;
      entries[vacancy.id] = { ...vacancy, status: 'queued', firstSeen: now, updated: now, note: '' };
      changed = true;
    }
    if (changed) this.persist({ ...this.state, entries });
  }

  update(id: string, status: Entry['status'], note: string) {
    const entry = this.state.entries[id];
    if (!entry) throw new Error('Вакансия отсутствует в журнале.');
    const updated: Entry = { ...entry, status, note, updated: new Date().toISOString() };
    if (status === 'attempt') updated.attemptDay = localDay();
    this.persist({ ...this.state, entries: { ...this.state.entries, [id]: updated } });
  }

  entry(id: string) { return this.state.entries[id]; }

  today() {
    const day = localDay();
    return Object.values(this.state.entries).filter(entry => entry.attemptDay === day).length;
  }

  summary(): Pick<Dashboard, 'counts' | 'entries' | 'today'> {
    const entries = Object.values(this.state.entries);
    const counts: Dashboard['counts'] = { queued: 0, attempt: 0, sent: 0, already: 0, skipped: 0, review: 0 };
    for (const entry of entries) counts[entry.status]++;
    entries.sort((a, b) => b.updated.localeCompare(a.updated));
    return { counts, entries: entries.slice(0, 250), today: this.today() };
  }
}
