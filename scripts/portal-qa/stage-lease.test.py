import hashlib, importlib.util, json, pathlib, unittest, tempfile, contextlib, os, fcntl, time
from unittest.mock import patch
p=pathlib.Path(__file__).resolve().parent/'manufacturer-request/stage-scope.py'
spec=importlib.util.spec_from_file_location('stage_lease',p)
guard=importlib.util.module_from_spec(spec);spec.loader.exec_module(guard)
class Lease(unittest.TestCase):
    def session(self, extra, mode='browser', connect=True, wrong_instance=False):
        jwks=b'{"keys":[{}]}';mid='qa-fixture-mail';digest=lambda v:hashlib.sha256(v).hexdigest()
        hello={'op':'hello','case':mode,'web':digest(jwks if connect else b'other'), 'mail':digest(mid.encode()), 'instance':('b' if wrong_instance else 'a')*64}
        mails=json.dumps({'messages':[{'ID':mid,'To':[{'Address':'operator@operator.local'}]}]}).encode()
        commands=iter([hello,*extra]);out=[]
        with patch.object(guard,'main_facts',return_value=None):
            guard.protocol(None,lambda:next(commands),out.append,lambda:contextlib.nullcontext(),lambda:'a'*64,lambda url:jwks if url.endswith('/certs') else mails)
        return out
    def test_browser_leases_bind_loopback_to_isolated_runtime(self):
        self.assertEqual(self.session([{'op':'close'}]),[{'ready':True,'imbcMailbox':False},{'closed':True}])
        with self.assertRaises(ValueError): self.session([{'op':'close'}],connect=False)
    def test_no_arbitrary_query_or_foreign_operation_on_browser_lease(self):
        for op in [{'op':'query','sql':'select true'},{'op':'observer','run':'invalid'},{'op':'absent','run':'invalid','bin':'invalid'}]:
            with self.subTest(op=op),self.assertRaises(ValueError): self.session([op])
    def test_observer_fact_is_bound_to_fresh_account_org_run_and_subject(self):
        run='00000000-0000-4000-8000-000000000001';org='00000000-0000-4000-8000-000000000002';acct='00000000-0000-4000-8000-000000000003'
        received=[]
        def sql(db,stmt,params): received.append((db,stmt,params));return 't'
        self.assertTrue(guard.observer(sql,{'op':'observer','run':run,'account':acct,'organization':org,'hash':'a'*64}))
        db,stmt,params=received[0];self.assertEqual(db,'imbc');self.assertIn("u.state='invited'",stmt);self.assertEqual(params['email'],'qa-observer-'+run+'@auth-qa.local')
        with self.assertRaises(ValueError):guard.observer(sql,{'op':'observer','run':run,'account':acct,'organization':org,'hash':'a'*64,'query':'select true'})

    # NFR-11: credentials/mail can be restored into a clone. The API instance is independently bound.
    def test_same_realm_and_same_mail_still_reject_other_api(self):
        with self.assertRaises(ValueError): self.session([{'op':'close'}],wrong_instance=True)
        self.assertEqual(self.session([{'op':'verify','instance':'a'*64},{'op':'close'}])[1],{'ok':True})
        with self.assertRaises(ValueError): self.session([{'op':'verify','instance':'b'*64}])
    def test_host_must_match_protected_enrollment(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'expected';p.write_text('qa-fixture-host\n')
            def owner(path):
                if path.stat().st_mode&0o077: raise ValueError('refused')
            with patch.object(guard,'trusted_file',side_effect=owner),patch.object(guard,'trusted_parents'):
                p.chmod(0o600);guard.expected_host(p,'qa-fixture-host')
                with self.assertRaises(ValueError):guard.expected_host(p,'sibling-qa')
                p.chmod(0o644)
                with self.assertRaises(ValueError):guard.expected_host(p,'qa-fixture-host')
    def test_reader_does_not_hold_deployment_lock_between_checks(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'lock';p.touch()
            with p.open('rb') as writer:
                with guard.short_lock(p):
                    with self.assertRaises(BlockingIOError):fcntl.flock(writer.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
                fcntl.flock(writer.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
                with self.assertRaises(ValueError):
                    with guard.short_lock(p):self.fail('entered during release')
    def test_deployment_receipt_rejects_modified_content_and_wrong_revision(self):
        lib=pathlib.Path(__file__).parent/'synthetic-catalog/staging.py';ds=importlib.util.spec_from_file_location('receipt_test',lib)
        mod=importlib.util.module_from_spec(ds);ds.loader.exec_module(mod)
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);src=base/'src';(src/'.git').mkdir(parents=True)
            rev='a'*40;(src/'.git/HEAD').write_text(rev+'\n');(src/'sample').write_bytes(b'first')
            stamp=base/'qa-source-receipt.json';stamp.write_text(json.dumps({'revision':rev,'files':{'sample':hashlib.sha256(b'first').hexdigest()}}))
            with patch.object(mod,'safe_file'),patch.object(mod,'safe_parents'):
                mod.source_receipt(src,rev,['sample'])
                with self.assertRaises(RuntimeError):mod.source_receipt(src,'b'*40,['sample'])
                (src/'sample').write_bytes(b'changed')
                with self.assertRaises(RuntimeError):mod.source_receipt(src,rev,['sample'])
    # NFR-11: test with real file locks. Slow facts release the writer, while a single on-wire request excludes it.
    def test_slow_fact_never_holds_lock_and_detects_release(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'lock';p.touch();state=['release-a']
            checked=guard.current_window(lambda:guard.short_lock(p),lambda:state[0],'release-a')
            with self.assertRaises(ValueError):
                with checked():
                    with p.open('rb') as other:
                        fcntl.flock(other.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
                        state[0]='release-b'
    def test_a_single_request_excludes_release_only_until_done_or_deadline(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'lock';p.touch();n='1'*32
            mid='qa-fixture-mail';jwks=b'{"keys":[{}]}'
            hello={'op':'hello','case':'browser','web':guard.digest(jwks),'mail':guard.digest(mid.encode()),'instance':'a'*64}
            mails=json.dumps({'messages':[{'ID':mid,'To':[{'Address':'operator@operator.local'}]}]}).encode()
            for timedout in (True,False):
                loss_time=[]
                steps=iter([hello,{'op':'pin','nonce':n,'instance':'a'*64},{'op':'close'}]);answers=[]
                def ask(deadline=None):
                    with p.open('rb') as other:
                        if deadline is not None:
                            self.assertGreater(deadline,guard.time.monotonic())
                            self.assertLessEqual(deadline-guard.time.monotonic(),7)
                            with self.assertRaises(BlockingIOError):fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
                            if timedout:loss_time.append(time.monotonic());raise EOFError('peer disconnected after dispatch')
                            return {'op':'done','nonce':n}
                        fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
                        return next(steps)
                def exercise():
                    with patch.object(guard,'main_facts',return_value=None),patch.object(guard,'REQUEST_TTL',0.15,create=True):
                        guard.protocol(None,ask,answers.append,lambda:contextlib.nullcontext(),lambda:'a'*64,
                            lambda url:jwks if url.endswith('/certs') else mails,pin=lambda:guard.short_lock(p))
                if timedout:
                    with self.assertRaises(EOFError):exercise()
                    self.assertGreaterEqual(time.monotonic()-loss_time[0],0.13)
                else:
                    exercise();self.assertIn({'released':True},answers)
                self.assertIn({'pinned':n},answers)
                with p.open('rb') as other:fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def test_no_remote_program_path_or_argv_in_envelope(self):
        v='a'*40;c='checkpoint.12345678'
        self.assertEqual(guard.scope_header({'revision':v,'checkpoint':c}),(v,c))
        for invalid in [{'revision':v,'checkpoint':c,'args':[]},{'revision':'wrong','checkpoint':c},{'revision':v,'checkpoint':'/tmp/backup'}]:
            with self.assertRaises(ValueError):guard.scope_header(invalid)
if __name__=='__main__':unittest.main()
