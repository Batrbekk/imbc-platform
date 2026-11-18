import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { WorkerModule } from '../src/worker/worker.module.js';
import { CooperationSchemaService } from '../src/modules/operator-cooperation/cooperation-schema.service.js';
import { FilePublicationReconciliationService } from '../src/modules/site-survey/file-publication-reconciliation.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import { PG_POOL } from '../src/database/database.module.js';
import { QUEUE } from '../src/infra/infra.module.js';
import { QUEUES, SCHEDULES } from '../src/jobs/queues.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { nativeContext } from './support/native-cohort.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Astra real WorkerModule cooperation startup', () => {
  vi.setConfig({ hookTimeout: 60000, testTimeout: 60000 });
  let pool: pg.Pool;
  let s3: http.Server;
  let roleCreated = false;
  const role = 'astra_v9_worker_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  const prior: Record<string, string | undefined> = {};
  const spies: ReturnType<typeof vi.spyOn>[] = [];
  const facts: unknown[] = [];
  const sendMail = vi.fn(async () => { throw new Error('All SMTP forbidden in this worker startup probe'); });
  const prepare = async (untilTag?: string) => {
    if (roleCreated) {
      await pool.query(`drop owned by ${pg.escapeIdentifier(role)};drop role ${pg.escapeIdentifier(role)}`);
      roleCreated = false;
    }
    await resetDatabase(pool);
    await applyMigrations(pool, fileURLToPath(new URL('../drizzle', import.meta.url)), '10s', untilTag ? {untilTag} : undefined);
    const boss = new PgBoss({ connectionString: process.env.TEST_DATABASE_URL!, schema: 'pgboss_auth_test', supervise: false, schedule: false });
    await boss.start();await boss.stop();
    await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, role);
    await pool.query(`grant usage on schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant all on all tables in schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant all on all sequences in schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant execute on all functions in schema pgboss_auth_test to ${pg.escapeIdentifier(role)}`);
  };
  beforeAll(async () => {
    expect(nativeContext().repositoryRoot).toBe(fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, ''));
    pool = openTestPool();
    s3 = http.createServer((req, res) => { res.writeHead(req.method === 'HEAD' ? 200 : 404);res.end(); });
    await new Promise<void>(ok => s3.listen(0, '127.0.0.1', ok));
    const u = new URL(process.env.TEST_DATABASE_URL!);u.username=role;u.password=password;
    const vars = {
      NODE_ENV:'test',DEPLOYMENT_ENV:'development',PROCESS_ROLE:'worker',LOG_LEVEL:'fatal',DATABASE_URL:u.href,PGBOSS_SCHEMA:'pgboss_auth_test',
      PUBLIC_URL:'http://127.0.0.1:3000',VALKEY_URL:'redis://127.0.0.1:1',S3_ENDPOINT:'http://127.0.0.1:'+(s3.address() as {port:number}).port,
      S3_REGION:'us-east-1',S3_ACCESS_KEY:'synthetic-local',S3_SECRET_KEY:'synthetic-local',OIDC_ISSUER:'http://127.0.0.1:1/realms/local',
      OIDC_CLIENT_SECRET:'synthetic-local',KEYCLOAK_ADMIN_CLIENT_SECRET:'synthetic-local',SESSION_SECRET:'synthetic-only-local-secret-32-characters',
      SMTP_URL:'smtp://127.0.0.1:1',COOKIE_SECURE:'false',DEV_FIXED_OTP_ENABLED:'false',DEV_FIXED_OTP_USER_ID:'',DEV_FIXED_OTP_ACCOUNTS:'[]',
    };
    for(const[k,v]of Object.entries(vars)){prior[k]=process.env[k];process.env[k]=v;}
    spies.push(vi.spyOn(Redis.prototype,'connect').mockResolvedValue(undefined),vi.spyOn(Redis.prototype,'ping').mockResolvedValue('PONG'),vi.spyOn(Redis.prototype,'get').mockResolvedValue(null),vi.spyOn(Redis.prototype,'set').mockResolvedValue('OK'),vi.spyOn(Redis.prototype,'del').mockResolvedValue(0),vi.spyOn(nodemailer,'createTransport').mockReturnValue({verify:async()=>true,sendMail,close:()=>undefined} as any));
    await prepare();
  });
  afterAll(async()=>{
    if(roleCreated){await pool.query(`drop owned by ${pg.escapeIdentifier(role)};drop role ${pg.escapeIdentifier(role)}`);roleCreated=false;}
    await pool?.end();if(s3)await new Promise<void>(ok=>s3.close(()=>ok()));
    for(const spy of spies)spy.mockRestore();for(const[k,v]of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    expect(sendMail).not.toHaveBeenCalled();writeNativeArtifact('astra-v9-worker-facts.json',JSON.stringify({facts,smtpCalls:sendMail.mock.calls.length,boundary:'Real WorkerModule and all business providers, actual restricted PG and reconciler; Redis/SMTP external seams; work/schedule registration observed without running payloads'},null,2));
  });
  const exercise = async(name:string,refuses:boolean)=>{
    const app = await NestFactory.create<NestExpressApplication>(WorkerModule,{logger:false,abortOnError:false});
    const gate=app.get(CooperationSchemaService),publication=app.get(FilePublicationReconciliationService),boss=app.get<PgBoss>(QUEUE);
    const events:string[]=[];const originalGate=gate.onModuleInit.bind(gate),originalReconcile=publication.reconcileAll.bind(publication);
    const gateSpy=vi.spyOn(gate,'onModuleInit').mockImplementation(async()=>{events.push('gate:start');await originalGate();events.push('gate:ready');});
    const recSpy=vi.spyOn(publication,'reconcileAll').mockImplementation(async()=>{events.push('reconcile:start');const r=await originalReconcile();events.push('reconcile:ready');return r;});
    const work=vi.spyOn(boss,'work').mockImplementation(async(name:any)=>{events.push('work:'+String(name));return 'captured-no-payload';});
    const schedule=vi.spyOn(boss,'schedule').mockImplementation(async(name:any)=>{events.push('schedule:'+String(name));});
    try{
      const current=(await app.get<pg.Pool>(PG_POOL).query('select current_user as role')).rows[0].role;expect(current).toBe(role);
      let error:unknown;try{await app.init();}catch(e){error=e;}
      facts.push({name,refusesExpected:refuses,error:error instanceof Error?error.message:null,events,ready:publication.isReady(),work:work.mock.calls.length,schedules:schedule.mock.calls.length,restrictedRole:true});
      if(refuses){expect(error).toBeInstanceOf(Error);expect((error as Error).message).toMatch(/cooperation migration0037 must be ready/i);expect(work).not.toHaveBeenCalled();expect(schedule).not.toHaveBeenCalled();expect(publication.isReady()).toBe(false);}
      else{expect(error).toBeUndefined();expect(publication.isReady()).toBe(true);expect(gateSpy).toHaveBeenCalledOnce();expect(work.mock.calls.length).toBe(Object.keys(QUEUES).length);expect(schedule.mock.calls.length).toBe(SCHEDULES.length);expect(events.indexOf('gate:ready')).toBeLessThan(events.findIndex(x=>x.startsWith('work:')));expect(events.indexOf('reconcile:ready')).toBeLessThan(events.findIndex(x=>x.startsWith('work:')));}
    }finally{await app.close();gateSpy.mockRestore();recSpy.mockRestore();work.mockRestore();schedule.mockRestore();}
  };
  it('normal0037 runs actual gate and reconciliation before registering handlers',async()=>exercise('normal37',false));
  it('disabled native seal refuses real WorkerModule before registration',async()=>{
    await pool.query('alter table works_with_mark_change disable trigger works_with_change_seal');
    try{await exercise('disabledSeal',true);}finally{await pool.query('alter table works_with_mark_change enable trigger works_with_change_seal');}
  });
  it('restored exact seal allows a fresh WorkerModule startup',async()=>exercise('restoredSeal',false));
  it('missing private serialization singleton refuses readiness even when tables and triggers exist',async()=>{
    const old=(await pool.query('select singleton,revision from major_operator_set_guard')).rows;
    await pool.query('alter table major_operator_set_guard disable trigger major_operator_guard_private;delete from major_operator_set_guard;alter table major_operator_set_guard enable trigger major_operator_guard_private');
    try{await exercise('missingSerializationSingleton',true);}finally{
      await pool.query('alter table major_operator_set_guard disable trigger major_operator_guard_private');
      for(const x of old)await pool.query('insert into major_operator_set_guard(singleton,revision)values($1,$2)',[x.singleton,x.revision]);
      await pool.query('alter table major_operator_set_guard enable trigger major_operator_guard_private');
    }
  });
  it('actual pre0037 database refuses real WorkerModule before registration',async()=>{await prepare('0036_operator_visits');await exercise('pre37',true);});
});
