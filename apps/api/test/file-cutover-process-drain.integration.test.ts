import { nativeContainerId } from './support/native-cohort.js';
import { registerNativeOwnedContainer } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { describe,expect,it } from 'vitest';
import { DockerLegacyFileDrain } from '../src/modules/files/legacy-file-drain.js';
import { LegacyFileDrainRequired } from '../src/modules/files/file-storage-reconciliation.js';
const exec=promisify(execFile);

describe.skipIf(!process.env.TEST_DATABASE_URL)('captured real old-process Docker supervisor proof',()=>{
 it('running process is refused, captured process and restart policy are stopped before drain confirmation',async()=>{
   if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Exclusive owner test cohort');
   const image=(await exec('docker',['inspect','--format','{{.Config.Image}}',nativeContainerId()],{timeout:10_000})).stdout.trim();
   const name='imbc-file-drain-test-'+randomUUID().replaceAll('-','');let id:string|undefined;
   try{
     id=(await exec('docker',['create','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--label','imbc.native.owner='+nativeContext().label,'--name',name,'--entrypoint','/bin/sh',image,'-c','while true; do sleep 1; done'],{timeout:30_000})).stdout.trim();
     registerNativeOwnedContainer(id);await exec('docker',['start',id],{timeout:10_000});
     const proof=new DockerLegacyFileDrain([id]);await expect(proof.assertDrained()).rejects.toBeInstanceOf(LegacyFileDrainRequired);
     await proof.stopAndDrain();await proof.assertDrained();
     expect(()=>new DockerLegacyFileDrain([])).toThrow(LegacyFileDrainRequired);expect(()=>new DockerLegacyFileDrain([name])).toThrow(LegacyFileDrainRequired);
   }finally{if(id)await exec('docker',['rm','--force',id],{timeout:10_000})}
 },60_000);
});
