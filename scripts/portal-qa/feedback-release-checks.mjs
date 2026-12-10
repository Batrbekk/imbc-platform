// Focused checks used by the two local reference/candidate runners with --release.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

export async function checkCounters(page, out, width) {
  await page.bringToFront();
  const targets = page.locator('#op01-kpi-grid [data-count-to]');
  await targets.first().waitFor({state:'attached'});
  assert.equal(await targets.count(), 5);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !document.querySelector('[data-count-to][data-display]'));
  const read = async reduced => {
    await page.emulateMedia({reducedMotion: reduced ? 'reduce' : 'no-preference'});
    return page.evaluate(() => new Promise(resolve => {
      const nodes = [...document.querySelectorAll('[data-count-to]')];
      const start = performance.now(), frames = [], gaps = [], widths = nodes.map(el => el.parentElement.offsetWidth);
      let prev, tickCount = 0, shifted = false, longTasks = [];
      const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(e => e.duration)));
      observer.observe({entryTypes:['longtask']});
      document.dispatchEvent(new Event('visibilitychange'));
      const tick = now => {
        if (prev !== undefined) gaps.push(now - prev);
        prev = now;
        const values = nodes.map(el => el.dataset.display);
        if (values.some(v => v !== undefined)) { tickCount++; frames.push(values.join('/')); }
        shifted ||= nodes.some((el,i) => el.parentElement.offsetWidth !== widths[i]);
        if (performance.now()-start < 480) return requestAnimationFrame(tick);
        observer.disconnect(); gaps.sort((a,b)=>a-b);
        resolve({frames:gaps.length, distinct:new Set(frames).size, animatedFrames:tickCount, shifted,
          p95FrameMs:+(gaps[Math.floor(gaps.length*.95)]||0).toFixed(1), longTasks,
          done:nodes.every(el=>!el.hasAttribute('data-display')), final:nodes.map(el=>el.parentElement.textContent.trim())});
      };
      requestAnimationFrame(tick);
    }));
  };
  const reduced = await read(true), animated = await read(false);
  assert.equal(reduced.distinct, 0);
  assert( animated.distinct >= 3 && animated.done && !animated.shifted);
  assert.deepEqual(reduced.final, animated.final);
  // Return using portal navigation while React Query still has the overview cached.
  await page.locator('#kpi-manufacturers a').click();
  await page.waitForURL('**/catalog*');
  await page.locator('[data-screen="OP-02"]').waitFor();
  await page.evaluate(() => {
    window.returnedCounterFrames = 0;
    const watch = new MutationObserver(mutations => {
      if (mutations.some(m => m.target.matches('[data-count-to]'))) {
        window.returnedCounterFrames++;
        if (window.returnedCounterFrames > 2) watch.disconnect();
      }
    });
    watch.observe(document.body,{attributes:true,subtree:true,attributeFilter:['data-display']});
  });
  await page.goBack();
  await page.waitForFunction(() => window.returnedCounterFrames > 2, null, {timeout:5000});
  await page.waitForFunction(() => !document.querySelector('#op01-kpi-grid [data-display]'));
  await page.locator('#op01-kpi-grid').screenshot({path:path.join(out,'operator-kpis-'+width+'.png')});
  return {width, reduced, animated, returned:true};
}

export async function fixturePdf(labels) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const Doc = require('pdfkit'), pdf = new Doc(), chunks = [];
  const finished = new Promise((resolve,reject) => {pdf.on('data',data=>chunks.push(data));pdf.on('end',()=>resolve(Buffer.concat(chunks)));pdf.on('error',reject);});
  pdf.text(labels.join('\n'));pdf.end();return finished;
}

export async function checkDownload(page, records, out, width) {
  const panelTrigger = page.getByRole('button',{name:'PDFs by product category'});
  await page.locator('#forecast-filters input').first().fill('Module 01');
  await page.locator('#forecast-filters input').first().press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.forecast-table tbody tr').length === 1);
  await panelTrigger.click();
  const save = page.getByRole('button',{name:'Download selection PDF'});
  await save.waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'),save.click()]);
  assert.equal(download.suggestedFilename(),'IMBC-forecast-selection.pdf');
  const bytes = await fs.readFile(await download.path());
  assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
  const record = records.findLast(r=>r.p.endsWith('/selection.pdf'));
  assert.equal(record.q.q,'Module 01');
  assert(record.q.editionId && record.q.expectedAccountId && record.q.expectedOrganizationId);
  assert(!('offset' in record.q) && !('size' in record.q));
  await page.getByRole('dialog').last().screenshot({path:path.join(out,'filtered-pdf-'+width+'.png')});
  await page.keyboard.press('Escape');
  return {width,bytes:bytes.length,filename:download.suggestedFilename(),query:record.q.q,pagingOmitted:true};
}
