import { unzipSync } from "fflate";
import type { ProfileFile } from "@imbc/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { archiveParts, makeArchive } from "@/features/profile/document-archive-data";

const file = (n:number, data:Partial<ProfileFile>={}) => ({fileId:`11111111-1111-4111-8111-${String(n).padStart(12,"0")}`,versionId:"22222222-2222-4222-8222-222222222222", versionNumber:n,
  originalName:"../materials.pdf",byteSize:3,mediaType:"application/pdf",contentAvailable:true,uploadedAt:null,canDownload:true,...data});
afterEach(()=>vi.unstubAllGlobals());
it("zips the exact permitted versions sequentially, with safe distinct filenames and actual file bytes",async()=>{
  const files=archiveParts([file(1),file(2,{canDownload:false}),file(3)])[0]!;
  const fetchMock=vi.fn(async(_url:RequestInfo | URL)=>new Response(new Uint8Array([1,2,3]),{headers:{"content-type":"application/pdf"}}));
  vi.stubGlobal("fetch",fetchMock);
  const archive=await makeArchive(files,new AbortController().signal,()=>true);
  const data=await new Promise<ArrayBuffer>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result as ArrayBuffer);reader.onerror=reject;reader.readAsArrayBuffer(archive);});
  const contents=unzipSync(new Uint8Array(data));expect(Object.keys(contents)).toEqual(["001_.._materials.pdf","002_.._materials.pdf"]);
  expect(Object.values(contents).map((bytes)=>[...bytes])).toEqual([[1,2,3],[1,2,3]]);
  expect(fetchMock.mock.calls.map((args)=>args[0])).toEqual(files.map((f)=>`/api/v1/files/${f.fileId}/content?version=${f.versionNumber}`));
});
it("discards incomplete archives on changed access, stale scope, or inconsistent bytes",async()=>{
  const files=archiveParts([file(1),file(2)])[0]!;
  const first=new Uint8Array([1,2,3]), signal=new AbortController().signal;
  vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(new Response(first)).mockResolvedValueOnce(new Response(null,{status:403})));
  await expect(makeArchive(files,signal,()=>true)).rejects.toThrow();
  const length=vi.fn().mockResolvedValueOnce(new Response(first.slice(0,1)));vi.stubGlobal("fetch",length);
  await expect(makeArchive(files,signal,()=>true)).rejects.toThrow();expect(length).toHaveBeenCalledTimes(1);
  vi.stubGlobal("fetch",vi.fn());await expect(makeArchive(files,signal,()=>false)).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();
});
it("splits large document selections into bounded ZIPs without silently excluding available files",()=>{
  const files=Array.from({length:6},(_,i)=>file(i+1,{byteSize:25*1024*1024}));
  const parts=archiveParts(files);expect(parts.map(p=>p.length)).toEqual([4,2]);expect(parts.flat()).toEqual(files);
});
