import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, screen, within, waitFor } from '@testing-library/react';
import { describe,it,expect } from 'vitest';
import { LpsPage } from '@/routes/app/lps';
import { LpsCompaniesPage } from '@/routes/app/lps-companies';
import { meKey } from '@/lib/session';
import en from '../messages/en.json';
import { lpsMe,LPS_ENTRY,LPS_COMPANY,stubLps } from './support/lps';
import { problem } from './support/api';
import { renderRoute } from './support/render';
let client:QueryClient;
function Entries(){const current=useQueryClient();useEffect(()=>{client=current;},[current]);return <LpsPage/>;}
function Companies(){const current=useQueryClient();useEffect(()=>{client=current;},[current]);return <LpsCompaniesPage/>;}
const routes=[{path:'/lps',Component:Entries},{path:'/lps/companies',Component:Companies}];
const shapes=[{path:'/lps',url:`/api/v1/lps/entries/${LPS_ENTRY.id}`,label:en.lpsProjects.form.scope,marker:LPS_ENTRY.scopeDescription},{path:'/lps/companies',url:`/api/v1/lps/companies/${LPS_COMPANY.id}`,label:en.lps.companyNameRequired,marker:LPS_COMPANY.name}];
describe('ASTRA LPS authority boundaries',()=>{
 it.each(shapes)('$path hides private editor and blocks Save after confirmed write403',async shape=>{
  stubLps('expert',{[`PUT ${shape.url}`]:problem(403,'forbidden')});
  const {user}=renderRoute(shape.path,{routes,locale:'en'});
  if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
  await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button",{name:en.lps.edit}));
  const dialog=await screen.findByRole('dialog');
  expect((within(dialog).getByRole('textbox',{name:shape.label}) as HTMLInputElement).value).toBe(shape.marker);
  await user.click(within(dialog).getByRole('button',{name:en.lps.save}));
  await within(dialog).findByText(en.lps.errors.forbidden);
  expect(within(dialog).queryByRole('textbox',{name:shape.label})).toBeNull();
  const save=within(dialog).queryByRole('button',{name:en.lps.save}) as HTMLButtonElement|null;
  expect(save===null||save.disabled).toBe(true);
 });
 it.each(shapes)('$path invalidates cached ClassG when same UID now belongs to operator organisation',async shape=>{
  stubLps('expert');
  renderRoute(shape.path,{routes,locale:'en'});
  await screen.findByRole('table');
  const me=lpsMe('expert');
  await act(async()=>{client.setQueryData(meKey,{...me,user:{...me.user,organizationId:'00000000-0000-4000-8000-000000099999',organizationType:'operator'}});});
  await waitFor(()=>expect(screen.queryByRole('table')).toBeNull());
  expect(screen.queryByText(shape.marker)).toBeNull();
 });
});

describe('ASTRA LPS safety controls',()=>{
 it.each(shapes)('$path preserves a recoverable editor on ordinary write503',async shape=>{
  stubLps('expert',{[`PUT ${shape.url}`]:problem(503,'busy')});
  const {user}=renderRoute(shape.path,{routes,locale:'en'});
  if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
  await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button",{name:en.lps.edit}));
  const dialog=await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button',{name:en.lps.save}));
  await waitFor(()=>expect((within(dialog).getByRole('button',{name:en.lps.save}) as HTMLButtonElement).disabled).toBe(false));
  expect((within(dialog).getByRole('textbox',{name:shape.label}) as HTMLInputElement).value).toBe(shape.marker);
 });
 it.each(shapes)('$path removes full cached facts when current role becomes operator',async shape=>{
  stubLps('expert');renderRoute(shape.path,{routes,locale:'en'});await screen.findByRole('table');
  await act(async()=>{client.setQueryData(meKey,lpsMe('operator'));});
  await waitFor(()=>expect(screen.queryByRole('table')).toBeNull());
  expect(screen.queryByText(shape.marker)).toBeNull();
 });
});
