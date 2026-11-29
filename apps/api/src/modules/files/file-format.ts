import { inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import type { AllowedMediaType } from '@imbc/contracts';
import { MAX_FILE_BYTES } from '@imbc/contracts';

export const PRESENTATION_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
type VerifiableMediaType = AllowedMediaType | typeof PRESENTATION_MEDIA_TYPE;

/** Bounded outer format proof only. Embedded payloads are neither inspected nor recursively unpacked. */
export function supportedFormat(bytes: Buffer, type: VerifiableMediaType): boolean {
  if(type==='application/pdf') {
    const text=bytes.toString('latin1');
    return /^%PDF-[12]\.\d(?:\r|\n|\s)/.test(text) && /\d+\s+\d+\s+obj\b/.test(text) && /%%EOF\s*$/.test(text.slice(-4096));
  }
  if(type==='image/jpeg') return bytes.length>4 && bytes.readUInt16BE(0)===0xffd8 && bytes.readUInt16BE(bytes.length-2)===0xffd9;
  if(type==='image/png') {
    if(bytes.length<45 || !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return false;
    let at=8, first=true, image=false;
    while(at+12<=bytes.length) {
      const n=bytes.readUInt32BE(at), end=at+12+n;if(end>bytes.length)return false;
      const kind=bytes.toString('ascii',at+4,at+8);
      if(first && (kind!=='IHDR'||n!==13||bytes.readUInt32BE(at+8)===0||bytes.readUInt32BE(at+12)===0))return false;
      first=false;if(kind==='IDAT')image=true;
      if(kind==='IEND')return n===0&&end===bytes.length&&image;
      at=end;
    }
    return false;
  }
  try { return officePackage(bytes,type); } catch { return false; }
}

type Entry={name:string;flags:number;method:number;compressed:number;uncompressed:number;offset:number};
const safe64=(bytes:Buffer,at:number)=>{const n=bytes.readBigUInt64LE(at);if(n>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Format size unavailable');return Number(n)};
function officePackage(bytes:Buffer,type:VerifiableMediaType):boolean {
  let end=-1;
  for(let at=bytes.length-22;at>=Math.max(0,bytes.length-22-65535);at--)
    if(bytes.readUInt32LE(at)===0x06054b50 && at+22+bytes.readUInt16LE(at+20)===bytes.length){end=at;break}
  if(end<0||bytes.readUInt16LE(end+4)!==0||bytes.readUInt16LE(end+6)!==0)return false;
  let count=bytes.readUInt16LE(end+10), size=bytes.readUInt32LE(end+12), start=bytes.readUInt32LE(end+16), directoryEnd=end;
  if(count===65535||size===0xffffffff||start===0xffffffff) {
    if(end<20||bytes.readUInt32LE(end-20)!==0x07064b50)return false;
    const z=safe64(bytes,end-12);if(z+56>end-20||bytes.readUInt32LE(z)!==0x06064b50||bytes.readUInt32LE(z+16)!==0||bytes.readUInt32LE(z+20)!==0)return false;
    count=safe64(bytes,z+32);size=safe64(bytes,z+40);start=safe64(bytes,z+48);directoryEnd=z;
  }
  if(count<1||count>Math.floor(bytes.length/46)||start+size!==directoryEnd)return false;
  const presentation = type === PRESENTATION_MEDIA_TYPE;
  if (presentation && count > 16_384) return false;
  const names=new Set<string>();let manifest:Entry|undefined,at=start;
  for(let i=0;i<count;i++) {
    if(at+46>directoryEnd||bytes.readUInt32LE(at)!==0x02014b50)return false;
    const flags=bytes.readUInt16LE(at+8),method=bytes.readUInt16LE(at+10),nameLength=bytes.readUInt16LE(at+28),extraLength=bytes.readUInt16LE(at+30),comment=bytes.readUInt16LE(at+32);
    if(at+46+nameLength+extraLength+comment>directoryEnd||bytes.readUInt16LE(at+34)!==0)return false;
    const name=bytes.toString('utf8',at+46,at+46+nameLength);if(names.has(name))return false;names.add(name);
    let compressed=bytes.readUInt32LE(at+20),uncompressed=bytes.readUInt32LE(at+24),offset=bytes.readUInt32LE(at+42);
    let ex=at+46+nameLength;const stop=ex+extraLength;
    while(ex+4<=stop){const id=bytes.readUInt16LE(ex),length=bytes.readUInt16LE(ex+2);if(ex+4+length>stop)return false;
      if(id===1){let p=ex+4;if(uncompressed===0xffffffff){if(p+8>ex+4+length)return false;uncompressed=safe64(bytes,p);p+=8}if(compressed===0xffffffff){if(p+8>ex+4+length)return false;compressed=safe64(bytes,p);p+=8}if(offset===0xffffffff){if(p+8>ex+4+length)return false;offset=safe64(bytes,p)}}ex+=4+length;
    }
    if(offset+30>start||bytes.readUInt32LE(offset)!==0x04034b50)return false;
    const localName=bytes.readUInt16LE(offset+26),localExtra=bytes.readUInt16LE(offset+28),data=offset+30+localName+localExtra;
    if(data+compressed>start||bytes.toString('utf8',offset+30,offset+30+localName)!==name)return false;
    if (presentation && ((flags & 0x2041) !== 0 || (method !== 0 && method !== 8)
      || /(?:^|\/)(?:vbaProject\.bin|activeX)(?:$|\/)/i.test(name)
      || (name === 'ppt/presentation.xml' && uncompressed === 0))) return false;
    if(name==='[Content_Types].xml')manifest={name,flags,method,compressed,uncompressed,offset};
    at+=46+nameLength+extraLength+comment;
  }
  if(at!==directoryEnd||!manifest||(manifest.flags&0x2041)!==0||manifest.uncompressed<1||manifest.uncompressed>MAX_FILE_BYTES)return false;
  const data=manifest.offset+30+bytes.readUInt16LE(manifest.offset+26)+bytes.readUInt16LE(manifest.offset+28);
  const packed=bytes.subarray(data,data+manifest.compressed);
  const xmlBytes=manifest.method===0?packed:manifest.method===8?inflateRawSync(packed,{maxOutputLength:manifest.uncompressed}):null;
  if(!xmlBytes||xmlBytes.length!==manifest.uncompressed)return false;
  const xml=xmlBytes.toString('utf8');
  // Confirm the package's real main-part format. No external XML entities are expanded or fetched.
  if(/<!DOCTYPE|<!ENTITY/i.test(xml)||!/<(?:[\w.-]+:)?Types\b[^>]*>/u.test(xml)||!/<\/(?:[\w.-]+:)?Types\s*>\s*$/u.test(xml))return false;
  if (presentation) return names.has('ppt/presentation.xml') && declaresPresentation(xml);
  const main=type==='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ?{part:'/word/document.xml',content:'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'}
    :{part:'/xl/workbook.xml',content:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'};
  if(!names.has(main.part.slice(1)))return false;
  return [...xml.matchAll(/<(?:[\w.-]+:)?Override\b([^>]*)\/?\s*>/gu)].some(match=>{
    const attrs=new Map([...match[1]!.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gu)].map(a=>[a[1]!,a[3]!]));
    return attrs.get('PartName')===main.part&&attrs.get('ContentType')===main.content;
  });
}

/** Inspect the actual presentation override; XML comments and macro-enabled declarations are not evidence. */
function declaresPresentation(xml: string): boolean {
  const namespace = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0, main = 0, valid = true;
  parser.on('doctype', () => { valid = false; });
  parser.on('opentag', tag => {
    depth++;
    if (tag.uri !== namespace || depth > 2 || (depth === 1 && tag.local !== 'Types')) valid = false;
    if (depth !== 2) return;
    const content = tag.attributes.ContentType?.value ?? '';
    if (/macroEnabled|vbaProject|activeX/i.test(content)) valid = false;
    if (tag.local === 'Override' && tag.attributes.PartName?.value === '/ppt/presentation.xml') {
      main++;
      if (content !== PRESENTATION_MEDIA_TYPE + '.main+xml') valid = false;
    }
  });
  parser.on('closetag', () => { depth--; });
  parser.write(xml).close();
  return valid && main === 1;
}
