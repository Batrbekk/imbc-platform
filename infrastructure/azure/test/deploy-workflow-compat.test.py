"""NFR-11: exercise the actual Actions destination and CLI selection steps without Azure."""
from pathlib import Path
import os, subprocess, tempfile, shutil
from textwrap import dedent

root=Path(__file__).resolve().parents[3]
flow=(root/'.github/workflows/deploy-dev.yml').read_text()
def script(name):
    step=flow.split('      - name: '+name+'\n',1)[1].split('\n      - ',1)[0]
    return dedent(step.split('        run: |\n',1)[1].split('\n      #',1)[0])
guard=script('Validate Azure dev destination')
assert flow.index('Validate Azure dev destination') < flow.index('azure/login@')
assert 'DEV_HOST: ${{ vars.AZURE_DEV_HOST }}' not in flow, 'Actions prints job environment before add-mask runs'
for configured,ok in [('false',False),('true',True)]:
    r=subprocess.run(['bash','-eu','-c',guard],env={**os.environ,'DEV_HOST_CONFIGURED':configured},capture_output=True)
    assert (r.returncode==0)==ok
resolve=script('Resolve and mask deployed destination')
assert resolve.index('::add-mask::') < resolve.index('>> "$GITHUB_ENV"')
for fqdn,ok in [('invalid/name',False), ('a..example.invalid',False), ('qa.example.invalid',True)]:
    with tempfile.TemporaryDirectory() as tmp:
        az=Path(tmp)/'az';az.write_text('#!/bin/bash\nif [[ "$1 $2" == "vm show" ]]; then echo fixtureadmin; else printf "[stdout]\\nIMBC_DEV_DESTINATION=%s\\n[stderr]\\n" "$FQDN"; fi');az.chmod(0o755)
        expected=Path(tmp)/'env'
        r=subprocess.run(['bash','-eu','-c',resolve],env={**os.environ,'PATH':tmp+':'+os.environ['PATH'],'AZURE_RESOURCE_GROUP':'fixture','AZURE_VM_NAME':'fixture','FQDN':fqdn,'GITHUB_ENV':str(expected),'RUNNER_TEMP':tmp},capture_output=True)
        assert (r.returncode==0)==ok and expected.exists()==ok
probe=resolve.split("<<'PROBE'\n",1)[1].split('\nPROBE',1)[0]
with tempfile.TemporaryDirectory() as tmp:
    file=Path(tmp)/'probe.sh';file.write_text(probe)
    fixture=Path(tmp)/'runuser';fixture.write_text('#!/bin/sh\nprintf "%s\\n" "$FIXTURE"');fixture.chmod(0o755)
    for account,name,ok in [('fixtureadmin','qa.example.invalid',True),('root','qa.example.invalid',False),('fixtureadmin','one.example.invalid\ntwo.example.invalid',False)]:
        r=subprocess.run([shutil.which('dash') or '/bin/sh',str(file),account],env={**os.environ,'PATH':tmp+':'+os.environ['PATH'],'FIXTURE':name},capture_output=True)
        assert (r.returncode==0)==ok
assert "env.DEV_HOST != vars.AZURE_DEV_HOST" in flow
origin=script('Deploy on VM (run-command)')
cli=origin.split('az vm run-command invoke',1)[0]
assert '--parameters "${pipeline_args[@]}"' in origin
for current in (False,True):
    with tempfile.TemporaryDirectory() as tmp:
        repo=Path(tmp);f=repo/'infrastructure/azure/vm-deploy.sh';f.parent.mkdir(parents=True)
        f.write_bytes((root/'infrastructure/azure/vm-deploy.sh').read_bytes() if current else b'#!/bin/bash\n[[ $# == 4 ]]\n')
        a=repo/'az';a.write_text('#!/bin/bash\necho fixtureoperator\n');a.chmod(0o755)
        env={**os.environ,'PATH':tmp+':'+os.environ['PATH'],'EXPECTED':str(5 if current else 4),'RUNNER_TEMP':tmp,'SHA':'a'*40,'GITHUB_REPOSITORY':'test/portal','DEV_HOST':'qa.example.invalid','AZURE_RESOURCE_GROUP':'test','AZURE_VM_NAME':'test'}
        r=subprocess.run(['bash','-eu','-c',cli+'\n[[ ${#pipeline_args[@]} == "$EXPECTED" ]]\nif [[ "$EXPECTED" == 5 ]]; then [[ "${pipeline_args[4]}" == fixtureoperator ]]; fi'],cwd=repo,env=env,capture_output=True)
        assert r.returncode==0
print('NFR-11: validation and both deployed CLI interfaces passed')
