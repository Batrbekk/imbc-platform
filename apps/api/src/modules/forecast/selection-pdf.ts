import PDFDocument from 'pdfkit';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import type {ForecastWorkspacePage} from '@imbc/contracts';

const labels = {
  kk: ['Сұраныс болжамы','Жазбалар','Тауар тобы','КПВЭД','ТН ВЭД'],
  ru: ['Прогноз спроса','Записей','Товарная группа','КПВЭД','ТН ВЭД'],
  en: ['Demand forecast','Records','Commodity group','KPVED','HS'],
} as const;
const font=fileURLToPath(new URL('../../../assets/NotoSans-Regular.ttf',import.meta.url));

/** Print only the manufacturer projection, in category order. Never read a publisher's source PDF. */
export function forecastSelectionPdf(first:ForecastWorkspacePage, load:(offset:number)=>Promise<ForecastWorkspacePage>, locale:string, signal:AbortSignal) {
  const t=labels[locale==='kk'||locale==='en'?locale:'ru'];
  const doc=new PDFDocument({size:'A4',margin:44,info:{Title:t[0]}});
  const abort=()=>doc.destroy(new Error('Selection closed'));
  signal.addEventListener('abort',abort,{once:true});
  doc.once('close',()=>signal.removeEventListener('abort',abort));
  async function write() {
    doc.font(font).fontSize(16).text(t[0]).fontSize(10).text(t[1]+': '+first.total);
    let offset=0, last='';
    while(offset<first.total){
      signal.throwIfAborted();
      const page=offset===0?first:await load(offset);
      if(page.edition?.id!==first.edition?.id || page.total!==first.total || page.offset!==offset || !page.items.length)
        throw new Error('Forecast selection changed');
      for(const row of page.items){
        if(doc.y>doc.page.height-125)doc.addPage();
        if(last!==row.commodity.id){doc.moveDown().fontSize(13).text(row.commodity.name);last=row.commodity.id;}
        doc.moveDown(0.5).fontSize(10).text(row.subcommodity.name+' · '+row.totalQuantity+' '+row.unit.name)
          .text(row.description).fontSize(8).text([row.sourceGroup && t[2]+': '+row.sourceGroup,
            row.kpvedCode && t[3]+': '+row.kpvedCode, row.kpvedName, t[4]+': '+row.tnVedCode].filter(Boolean).join(' · '));
      }
      offset+=page.items.length;
    }
    doc.end();
  }
  // Start once the HTTP consumer can observe failures, including a later edition/access change.
  setImmediate(()=>void write().catch(error=>doc.destroy(error)));
  return doc as Readable;
}
