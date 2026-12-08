import { describe, expect, it } from 'vitest';
import { renderMail, toLocale, renderNotification } from '../src/mail/templates.js';

describe('письма', () => {
  it('код входа на языке учётной записи, казахский по умолчанию', () => {
    expect(renderMail('NOT-02', 'ru', { code: '123456', minutes: 10 }).subject).toContain('Код входа');
    expect(renderMail('NOT-02', 'en', { code: '123456', minutes: 10 }).text).toContain('valid for 10 minutes');
    const kk = renderMail('NOT-02', 'xx', { code: '123456', minutes: 10 });
    expect(kk.subject).toContain('кіру коды');
    expect(kk.html).toContain('lang="kk"');
    expect(toLocale(undefined)).toBe('kk');
  });

  it('экранирует значения в HTML', () => {
    const m = renderMail('NOT-03', 'ru', { minutes: 15, link: 'https://x/<script>' });
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;');
  });
  it('binds the actual inquiry and export, with no masked identity anywhere in the message', () => {
    const mail = renderNotification('NOT-13', 'ru', {
      displayId: 'REQ-4172',
      subject: 'Запрос <А>',
      identity: 'private sender',
      masked: 'true',
      attachments: '2',
      name: 'Получатель',
      section: 'Документы',
      message: 'Нужен документ',
      link: 'https://imbc.local/manufacturer/requests',
    });
    expect(mail.subject).toContain('REQ-4172');
    for (const body of [mail.html, mail.text]) {
      expect(body).toContain('Отправитель скрыт');
      expect(body).not.toContain('private sender');
    }
    expect(mail.html).toContain('Запрос &lt;А&gt;');
    const file = renderNotification('NOT-09', 'en', {
      name: 'Weekly valves',
      format: 'XLSX',
      count: '0',
      date: '2026-12-08',
      link: 'https://imbc.local/catalog/download/123',
    });
    expect(file.text).toContain('Companies in export: 0');
    expect(file.html).toContain('Weekly valves');
    expect(file.html).toContain('href="https://imbc.local/catalog/download/123"');
  });
});
