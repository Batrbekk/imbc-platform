// Live browser cases; the caller pins the deployment, supplies exactly the synthetic sessions
// and their specific write opt-ins. No CLI, cookies, credentials, screenshots or exported rows.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const need = (ok, code) => {
  if (!ok) throw new Error(code);
};
async function guard(ctx, name) {
  need(ctx?.writeCases instanceof Set && ctx.writeCases.has(name), 'case_not_enabled');
  need(
    typeof ctx.verifyTarget === 'function' && typeof ctx.signIn === 'function' && typeof ctx.signOut === 'function',
    'missing_target_guard',
  );
  need(typeof ctx.runId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{2,60}$/.test(ctx.runId), 'invalid_run_identifier');
  const u = new URL(ctx.base);
  need(u.origin === ctx.base && !u.username && !u.password, 'invalid_origin');
  need((await ctx.verifyTarget()) !== false, 'target_not_verified');
}
function observe(page, ctx, path, method, match = () => true) {
  return page.waitForResponse(
    (r) => {
      const u = new URL(r.url());
      return (
        u.origin === ctx.base &&
        (typeof path === 'string' ? u.pathname === path : path.test(u.pathname)) &&
        r.request().method() === method &&
        match(r, u)
      );
    },
    { timeout: 45000 },
  );
}
function sameTarget(s, c) {
  need(new URL(s.page.url()).origin === c.base, 'wrong_page_origin');
}
async function ownedSession(ctx, role) {
  const s = await ctx.signIn(role, 'en');
  sameTarget(s, ctx);
  need(s.page && s.context, 'missing_browser_session');
  return s;
}
async function cleanupSessions(ctx, sessions) {
  let ok = true;
  for (const s of sessions.reverse()) {
    try {
      await s.page.keyboard.press('Escape');
      await ctx.signOut(s);
    } catch {
      ok = false;
    }
  }
  return ok;
}
async function verified(ctx, name, page) {
  await guard(ctx, name);
  sameTarget({ page }, ctx);
}
const safeErr = (error) => (/^[a-z_]{3,72}$/.test(error?.message ?? '') ? error.message : 'browser_or_http_assertion');
export async function helpPublication(ctx) {
  const name = 'help-publication';
  await guard(ctx, name);
  const title = 'QA-HELP-' + ctx.runId,
    ls = ['en', 'ru', 'kk'],
    sessions = [],
    proof = {
      case: name,
      passed: false,
      published: false,
      visibleWithoutReload: false,
      withdrawnWithoutReload: false,
      cleanup: 'not_needed',
      signedOut: false,
    };
  let a,
    o,
    id,
    attempted = false,
    removing = false,
    phase = 'login',
    problem;
  const remove = async () => {
    await verified(ctx, name, a);
    await a.goto(ctx.base + '/admin/content/help');
    await a.getByRole('searchbox').fill(title);
    const row = a.locator('[data-fa="ed-article-menu"][data-fv="' + id + '"]');
    await row.waitFor();
    const owned = row.locator('xpath=ancestor::tr[1]');
    need((await owned.innerText()).includes(title), 'owned_article_mismatch');
    await row.click();
    await a.locator('[data-fa="ed-article-delete"]').click();
    const dlg = a.getByRole('dialog');
    await verified(ctx, name, a);
    removing = true;
    const [r] = await Promise.all([
      observe(
        a,
        ctx,
        '/api/v1/admin/help/articles/' + id,
        'DELETE',
        (r) => r.request().postDataJSON()?.expectedVersion === 1,
      ),
      dlg.getByRole('button', { name: 'Delete', exact: true }).click(),
    ]);
    need(r.ok(), 'withdraw_failed');
    proof.cleanup = 'withdrawn';
  };
  try {
    const admin = await ownedSession(ctx, 'administrator');
    sessions.push(admin);
    const operator = await ownedSession(ctx, 'operator');
    sessions.push(operator);
    a = admin.page;
    o = operator.page;
    phase = 'open';
    await Promise.all([a.goto(ctx.base + '/admin/content/help'), o.goto(ctx.base + '/help')]);
    await a.locator('[data-editorial="help"]').waitFor();
    await o.locator('[data-role-help="operator"] #help-faq-list').waitFor();
    let navigation = 0;
    o.on('request', (r) => {
      if (r.isNavigationRequest() && r.frame() === o.mainFrame()) navigation++;
    });
    phase = 'prepare';
    await a.getByRole('button', { name: 'Add article', exact: true }).click();
    const d = a.getByRole('dialog');
    for (const l of ls) {
      await d.getByRole('tab', { name: l.toUpperCase(), exact: true }).click();
      await d.locator('#ed-title-' + l).fill(title + ' ' + l);
      await d.locator('#ed-body-' + l).fill('Synthetic QA ' + ctx.runId + ' ' + l);
    }
    await d.getByRole('checkbox', { name: 'Operator', exact: true }).check();
    await d.locator('#ed-help-state').selectOption('published');
    await verified(ctx, name, a);
    phase = 'publish';
    attempted = true;
    const [cr] = await Promise.all([
      observe(a, ctx, /^\/api\/v1\/admin\/help\/articles\/[a-f0-9-]{36}$/, 'PUT', (r) => {
        const b = r.request().postDataJSON();
        return (
          b?.expectedVersion === 0 &&
          b.article?.title?.en === title + ' en' &&
          b.article?.roles?.length === 1 &&
          b.article.roles[0] === 'operator'
        );
      }),
      d.getByRole('button', { name: 'Save', exact: true }).click(),
    ]);
    need(cr.ok(), 'publication_failed');
    const created = await cr.json();
    need(
      uuid.test(created.id) && created.version === 1 && new URL(cr.url()).pathname.endsWith('/' + created.id),
      'unknown_article',
    );
    id = created.id;
    proof.published = true;
    proof.cleanup = 'due';
    phase = 'observe_publication';
    await o.bringToFront();
    const faq = o.locator('#help-question-' + id);
    await faq.waitFor({ timeout: 75000 });
    need((await faq.innerText()).includes(title + ' en') && navigation === 0, 'unconfirmed_poll');
    if ((await faq.getAttribute('aria-expanded')) !== 'true') await faq.click();
    const answer = o.locator('#help-answer-' + id + '[aria-hidden="false"][data-open="true"]');
    await answer.getByText('Synthetic QA ' + ctx.runId + ' en', { exact: true }).waitFor();
    need((await faq.getAttribute('aria-expanded')) === 'true', 'article_not_expanded');
    proof.visibleWithoutReload = true;
    phase = 'withdraw';
    await a.bringToFront();
    await remove();
    phase = 'observe_withdrawal';
    await o.bringToFront();
    await faq.waitFor({ state: 'detached', timeout: 75000 });
    need(navigation === 0, 'unexpected_navigation');
    proof.withdrawnWithoutReload = true;
  } catch (e) {
    problem = safeErr(e);
    if (attempted && !id) proof.cleanup = 'unknown_outcome';
    if (removing && proof.cleanup === 'due') proof.cleanup = 'unverified';
  } finally {
    if (id && !removing && proof.cleanup === 'due')
      try {
        await remove();
      } catch {
        proof.cleanup = 'unverified';
      }
    proof.signedOut = await cleanupSessions(ctx, sessions);
    if (!proof.signedOut && !problem) problem = 'logout_failed';
  }
  proof.passed = !problem && proof.published && proof.withdrawnWithoutReload && proof.cleanup === 'withdrawn';
  return { ...proof, ...(problem ? { failedAt: phase, reason: problem } : {}) };
}
// Source CSV quotes every cell and uses semicolon, CRLF and UTF-8 BOM. Parse quoted newlines
// and escaped quotes. Never return customer, contact or organisation values in the receipt.
export function inspectOwnedCsv(bytes, fixture, expectedRows) {
  need(
    bytes.length <= 16 * 1024 * 1024 && bytes.length > 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191,
    'invalid_csv_encoding',
  );
  const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const records = [];
  let i = 0;
  while (i < s.length) {
    const record = [];
    for (;;) {
      need(s[i++] === '"', 'invalid_csv_cell');
      let value = '';
      let end = false;
      while (i < s.length) {
        const x = s[i++];
        if (x !== '"') {
          value += x;
          continue;
        }
        if (s[i] === '"') {
          value += '"';
          i++;
          continue;
        }
        end = true;
        break;
      }
      need(end, 'unterminated_csv_cell');
      record.push(value);
      if (s[i] === ';') {
        i++;
        continue;
      }
      need(s.slice(i, i + 2) === '\r\n', 'invalid_csv_line');
      i += 2;
      break;
    }
    records.push(record);
    need(records.length <= expectedRows + 1, 'unexpected_csv_count');
  }
  const [h, ...r] = records;
  need(
    h &&
      h[0] === 'bin' &&
      h.includes('company_name_en') &&
      h.includes('company_legal_name') &&
      h.includes('product_name_en') &&
      h.includes('certificates'),
    'invalid_csv_header',
  );
  need(
    r.length === expectedRows &&
      r.length > 0 &&
      r.every(
        (row) =>
          row.length === h.length &&
          row[0] === fixture.bin &&
          [row[h.indexOf('company_name_en')], row[h.indexOf('company_legal_name')]].includes(fixture.companyName),
      ),
    'unexpected_csv_profile',
  );
  return r.length;
}
export async function subscriptionCsv(ctx) {
  const tag = 'subscription-csv';
  await guard(ctx, tag);
  const fixture = ctx.fixtures?.catalogExport ?? { bin: '999999990101', companyName: 'Portal QA SYNTHETIC Alpha' };
  const ownerName = 'QA-SUB-' + ctx.runId,
    reportName = 'QA-CSV-' + ctx.runId,
    root = '/api/v1/catalog/subscriptions',
    sessions = [],
    proof = {
      case: tag,
      passed: false,
      fixture: 'unverified',
      subscription: false,
      download: false,
      history: false,
      cleanup: 'not_needed',
      signedOut: false,
    };
  need(
    /^\d{12}$/.test(fixture.bin) &&
      typeof fixture.companyName === 'string' &&
      /(?:^|[ -])(?:SYNTHETIC|UAT|QA)(?:[ -]|$)/i.test(fixture.companyName),
    'fixture_not_synthetic',
  );
  let p,
    id,
    attempted = false,
    removing = false,
    problem,
    phase = 'login';
  const go = async (tab) => {
    await p.goto(ctx.base + '/catalog/subscriptions' + (tab === 'history' ? '?tab=history' : ''));
    await p.locator('[data-cabinet-result="catalog-subscriptions"]').waitFor();
  };
  const remove = async () => {
    await verified(ctx, tag, p);
    await go('subscriptions');
    const detail = p.locator('[data-fa="subscription-detail"][data-fv="' + id + '"]').filter({ hasText: ownerName });
    await detail.first().waitFor();
    need((await detail.first().innerText()).includes(ownerName), 'owned_subscription_mismatch');
    const menu = p.locator('[data-fa="subscription-menu"][data-fv="' + id + '"]');
    await menu.click();
    await p.locator('[data-fa="subscription-delete"]').click();
    await verified(ctx, tag, p);
    removing = true;
    const [r] = await Promise.all([
      observe(p, ctx, root + '/' + id, 'DELETE'),
      p.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click(),
    ]);
    need(r.ok(), 'subscription_delete_failed');
    await detail.first().waitFor({ state: 'detached' });
    proof.cleanup = 'deleted';
  };
  try {
    const op = await ownedSession(ctx, 'operator');
    sessions.push(op);
    p = op.page;
    phase = 'fixture';
    const qs = new URLSearchParams({ q: fixture.bin });
    const [response] = await Promise.all([
      observe(p, ctx, '/api/v1/catalog/search', 'GET', (_r, u) => u.searchParams.get('q') === fixture.bin),
      p.goto(ctx.base + '/catalog?' + qs),
    ]);
    need(response.ok(), 'catalog_unavailable');
    const body = await response.json(),
      r = body.items?.[0];
    need(
      body.total === 1 &&
        body.items?.length === 1 &&
        r.bin === fixture.bin &&
        [r.nameEn, r.nameRu].includes(fixture.companyName),
      'blocked_fixture',
    );
    proof.fixture = 'verified';
    phase = 'create_subscription';
    await go('subscriptions');
    await p.locator('[data-fa="subscription-new"]').click();
    let d = p.getByRole('dialog');
    await d.locator('#final-sub-name').fill(ownerName);
    await d.getByRole('radio', { name: 'CSV', exact: true }).check();
    await d.locator('#subscription-selection-q').fill(fixture.bin);
    await verified(ctx, tag, p);
    attempted = true;
    const [create] = await Promise.all([
      observe(p, ctx, root, 'POST', (r) => {
        const b = r.request().postDataJSON();
        return b?.name === ownerName && b.format === 'csv' && b.filters?.q === fixture.bin;
      }),
      d.locator('#final-sub-save').click(),
    ]);
    need(create.ok(), 'subscription_create_failed');
    const sub = await create.json();
    need(
      uuid.test(sub.id) && sub.name === ownerName && sub.format === 'csv' && sub.filters?.q === fixture.bin,
      'unverified_subscription',
    );
    id = sub.id;
    proof.subscription = true;
    proof.cleanup = 'due';
    phase = 'generate_csv';
    await go('history');
    await p.locator('[data-fa="report-new"]').click();
    d = p.getByRole('dialog');
    await d.locator('#final-export-name').fill(reportName);
    await d.getByRole('radio', { name: 'CSV', exact: true }).check();
    const fresh = observe(
      p,
      ctx,
      '/api/v1/catalog/exports/preview',
      'POST',
      (r) => r.request().postDataJSON()?.q === fixture.bin,
    );
    await d.locator('#export-selection-q').fill(fixture.bin);
    const pr = await fresh;
    need(pr.ok(), 'preview_refused');
    const pre = await pr.json();
    need(
      pre.profileCount === 1 && Number.isSafeInteger(pre.rowCount) && pre.rowCount > 0 && pre.rowCount <= 1000,
      'unexpected_preview_scope',
    );
    await verified(ctx, tag, p);
    const [jobResp, dl] = await Promise.all([
      observe(p, ctx, root + '/on-demand', 'POST', (r) => {
        const b = r.request().postDataJSON();
        return b?.name === reportName && b.format === 'csv' && b.filters?.q === fixture.bin;
      }),
      p.waitForEvent('download', { timeout: 65000 }),
      d.locator('#final-export-save').click(),
    ]);
    need(jobResp.ok(), 'export_refused');
    const job = await jobResp.json();
    need(
      uuid.test(job.id) &&
        uuid.test(job.fileId) &&
        job.name === reportName &&
        job.state === 'ready' &&
        job.format === 'csv' &&
        job.filters?.q === fixture.bin &&
        job.rowCount === pre.rowCount,
      'unconfirmed_csv_job',
    );
    try {
      const url = new URL(dl.url());
      need(
        url.origin === ctx.base &&
          url.pathname === root + '/files/' + job.fileId + '/content' &&
          dl.suggestedFilename().endsWith('.csv'),
        'unexpected_download',
      );
      const stream = await dl.createReadStream();
      need(stream, 'missing_download');
      const b = [];
      let total = 0;
      for await (const chunk of stream) {
        total += chunk.length;
        need(total <= 16 * 1024 * 1024, 'csv_too_large');
        b.push(chunk);
      }
      need(!(await dl.failure()), 'download_failed');
      proof.rowCount = inspectOwnedCsv(Buffer.concat(b), fixture, pre.rowCount);
      proof.download = true;
    } finally {
      await dl.delete();
    }
    phase = 'confirm_history';
    await go('history');
    await p
      .locator('[data-fa="report-detail"][data-fv="' + job.id + '"]')
      .filter({ hasText: reportName })
      .first()
      .waitFor();
    proof.history = true;
    phase = 'cleanup';
    await remove();
  } catch (e) {
    problem = safeErr(e);
    if (attempted && !id) proof.cleanup = 'unknown_outcome';
    if (removing && proof.cleanup === 'due') proof.cleanup = 'unverified';
  } finally {
    if (id && !removing && proof.cleanup === 'due')
      try {
        await remove();
      } catch {
        proof.cleanup = 'unverified';
      }
    proof.signedOut = await cleanupSessions(ctx, sessions);
    if (!proof.signedOut && !problem) problem = 'logout_failed';
  }
  proof.passed = !problem && proof.subscription && proof.download && proof.history && proof.cleanup === 'deleted';
  return { ...proof, ...(problem ? { failedAt: phase, reason: problem } : {}) };
}
