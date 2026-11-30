import { strToU8, zipSync } from "fflate";
import {describe, expect, it} from "vitest";
import {officePreview} from "@/features/profile/office-file-preview";
const archive=(entries:Record<string,string>)=>zipSync(Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,strToU8(value)])));
describe("read-only staff Office previews",()=>{
 it("shows real paragraphs as text without embedding markup, following relationship targets or running macros",()=>{
  expect(officePreview(archive({"word/document.xml":'<w:document xmlns:w="urn:word"><w:p><w:r><w:t>Department </w:t></w:r><w:r><w:t>&lt;b&gt;Engineering&lt;/b&gt;</w:t></w:r></w:p></w:document>',"word/vbaProject.bin":"not opened"}),"docx"))
   .toEqual([{heading:"",lines:["Department <b>Engineering</b>"]}]);
 });
 it("does not expand unaudited external XML entities or oversized document XML",()=>{
  expect(()=>officePreview(archive({"word/document.xml":'<!DOCTYPE doc [<!ENTITY office "synthetic">]><doc/>'}),"docx")).toThrow();
  expect(()=>officePreview(archive({"word/document.xml":"a".repeat(4*1024*1024+1)}),"docx")).toThrow();
 });
 it("reads sheet names, columns and cached results without evaluating formulas or resolving external sheets",()=>{
  const data=archive({"xl/workbook.xml":'<book xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheet name="Staff" r:id="r1"/><sheet name="External" r:id="r2"/></book>',
    "xl/_rels/workbook.xml.rels":'<rels><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" TargetMode="External" Target="not-a-file"/></rels>',
    "xl/sharedStrings.xml":"<strings><si><r><t>Engineers</t></r></si></strings>",
    "xl/worksheets/sheet1.xml":'<sheet><row><c r="A2" t="s"><v>0</v></c><c r="C2"><f>1+2</f><v>3</v></c></row></sheet>'});
  expect(officePreview(data,"xlsx")).toEqual([{heading:"Staff",lines:["Engineers\t\t3"]}]);
 });
});
