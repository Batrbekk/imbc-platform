import 'reflect-metadata';
import pg from 'pg';
/** Host/admin invocation; it cannot assert SMTP delivery or release an unknown reservation. */
export async function reconcileFreshnessMail(pool:pg.Pool,kind:'quarterly'|'certificate',id:string) {
 const c=await pool.connect();try {
  await c.query('BEGIN');
  const result=await c.query<{proved:boolean}>('select quarterly_reconcile_mail($1,$2::uuid) proved',[kind,id]);
  await c.query('COMMIT');return result.rows[0]?.proved===true;
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
export async function unresolvedFreshnessMail(pool:pg.Pool) {
 return (await pool.query(`select 'quarterly' kind,id::text,disposition,attempted_at from quarterly_mail_attempt where disposition in('started','uncertain')
 union all select 'certificate',batch_id::text,disposition,attempted_at from certificate_expiry_attempt where disposition in('started','uncertain') order by attempted_at,id`)).rows;
}
async function main(){
 const [command,kind,id,...extra]=process.argv.slice(2);if(extra.length||!['report','reconcile'].includes(command??''))throw new Error('Usage: reconcile-mail.cli report | reconcile quarterly|certificate UUID');
 if(command==='reconcile'&&(!['quarterly','certificate'].includes(kind??'')||!id||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))throw new Error('Invalid reconciliation identity');
 if(!process.env.DATABASE_URL)throw new Error('Admin DATABASE_URL required');
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1});try{
  if(command==='report') process.stdout.write(JSON.stringify({unresolved:await unresolvedFreshnessMail(pool)})+'\n');
  else {const proved=await reconcileFreshnessMail(pool,kind as 'quarterly'|'certificate',id!);process.stdout.write(JSON.stringify({kind,id,proved,held:!proved})+'\n');if(!proved)process.exitCode=2;}
 }finally{await pool.end();}
}
if(process.argv[1]?.endsWith('/reconcile-mail.cli.js'))main().catch(()=>{process.stderr.write('Reconciliation failed; reservations remain held.\n');process.exitCode=1;});
