import hashlib, importlib.util, json, pathlib, unittest
from unittest.mock import patch
p=pathlib.Path(__file__).resolve().parent/'manufacturer-request/stage-scope.py'
spec=importlib.util.spec_from_file_location('stage_lease',p)
guard=importlib.util.module_from_spec(spec);spec.loader.exec_module(guard)
class Lease(unittest.TestCase):
    def session(self, extra, mode='browser', connect=True):
        jwks=b'{"keys":[{}]}';mid='qa-fixture-mail';digest=lambda v:hashlib.sha256(v).hexdigest()
        hello={'op':'hello','case':mode,'web':digest(jwks if connect else b'other'), 'mail':digest(mid.encode())}
        mails=json.dumps({'messages':[{'ID':mid,'To':[{'Address':'operator@operator.local'}]}]}).encode()
        commands=iter([hello,*extra]);out=[]
        with patch.object(guard,'main_facts',return_value=None):
            guard.protocol(None,lambda:next(commands),out.append,lambda url:jwks if url.endswith('/certs') else mails)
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
    def test_no_remote_program_path_or_argv_in_envelope(self):
        v='a'*40;c='checkpoint.12345678'
        self.assertEqual(guard.scope_header({'revision':v,'checkpoint':c}),(v,c))
        for invalid in [{'revision':v,'checkpoint':c,'args':[]},{'revision':'wrong','checkpoint':c},{'revision':v,'checkpoint':'/tmp/backup'}]:
            with self.assertRaises(ValueError):guard.scope_header(invalid)
if __name__=='__main__':unittest.main()
