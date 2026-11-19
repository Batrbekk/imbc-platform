"""Offline verification of a separately trusted scanner's execution; never execute a scanner."""
import base64
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import tarfile
import tempfile

NS = "imbc-release2-target-sca-v1"
HEX = re.compile(r"[0-9a-f]{64}")
TOOLS = {
    "syft": {"version":"1.57.2", "binarySha256":"a55d46242c69903c31c10fdceb4579a9f712280b6994001949f8ef634558a99f",
             "configSha256":"6b226d847032900aaea856ec696b5385284b9442f64572863d71b0d27d14e641"},
    "grype": {"version":"0.122.1", "binarySha256":"df8effdd7d4069cfd8762516aa37ddc9e5bf026469f4f509daae2ef730c517f1",
              "configSha256":"b3af539ff4ee1b8a1d447cccc7592b0ea9ae16309fa88aa21d68378b84992096"},
}
H = lambda b: hashlib.sha256(b).hexdigest()
ROLES = {"api","file-cutover","web","renderer","identity"}
INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
CONFIG = "application/vnd.oci.image.config.v1+json"

class Rejected(Exception):
    pass

def ok(test):
    if not test:
        raise Rejected()

def digest(v):
    return isinstance(v,str) and HEX.fullmatch(v) and v != "0"*64

def environment(root):
    return {"HOME":root+"/empty-home","XDG_CONFIG_HOME":root+"/empty-config","XDG_CACHE_HOME":root+"/cache",
            "GRYPE_DB_CACHE_DIR":root+"/db","GRYPE_DB_AUTO_UPDATE":"false","GRYPE_CHECK_FOR_APP_UPDATE":"false",
            "GRYPE_EXTERNAL_SOURCES_ENABLE":"false","SYFT_CHECK_FOR_APP_UPDATE":"false","LC_ALL":"C","TZ":"UTC"}

def commands(root,role,platform,manifest,input_sha):
    sbom=root+"/reports/"+role+".syft.json"
    return {"syftArgv":[root+"/bin/syft","scan","oci-archive:"+root+"/inputs/"+input_sha+".tar","--platform",platform,
                       "--scope","squashed","--source-name","imbc/"+role,"--source-version",manifest,
                       "--config",root+"/config/syft.yaml","-o","syft-json="+sbom,"--quiet"],
            "grypeArgv":[root+"/bin/grype","sbom:"+sbom,"--config",root+"/config/grype.yaml","-o","json","--quiet"],
            "grypeStdout":root+"/reports/"+role+".grype.json"}

def signature(authority, raw, sig):
    ok(set(authority)=={"kind","operator","publicKey"} and authority["kind"]=="imbc-sca-authority.v1"
       and re.fullmatch(r"[a-z][a-z0-9-]{2,63}",authority["operator"]))
    match=re.fullmatch(r"ssh-ed25519 ([a-zA-Z0-9+/]{68})",authority["publicKey"])
    ok(match is not None)
    key=base64.b64decode(match[1],validate=True)
    ok(len(key)==51 and key.startswith(b"\0\0\0\x0bssh-ed25519\0\0\0\x20") and
       len(sig)<=2048 and sig.startswith(b"-----BEGIN SSH SIGNATURE-----\n"))
    with tempfile.TemporaryDirectory(prefix="imbc-sca-signature-") as root:
        root=Path(root); signers=root/"allowed"; detached=root/"signature"
        signers.write_text(authority["operator"]+' namespaces="'+NS+'" '+authority["publicKey"]+'\n',encoding="ascii")
        detached.write_bytes(sig)
        p=subprocess.run(["/usr/bin/ssh-keygen","-Y","verify","-f",str(signers),"-I",authority["operator"],"-n",NS,
                          "-s",str(detached)],input=raw,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                         env={"PATH":"/usr/bin:/bin","LC_ALL":"C"},timeout=10)
        ok(p.returncode==0)

@contextmanager
def material(fd, expected):
    ok(digest(expected))
    with os.fdopen(os.open(expected,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW,dir_fd=fd),"rb") as f:
        st=os.fstat(f.fileno())
        def stamp(s): return (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
        ok(stat.S_ISREG(st.st_mode) and 0<st.st_size<=8*1024**3)
        h=hashlib.sha256()
        while block:=f.read(1024*1024):
            h.update(block)
        ok(h.hexdigest()==expected and f.tell()==st.st_size)
        f.seek(0)
        yield f
        ok(stamp(os.fstat(f.fileno()))==stamp(st))

def archive(f,record,parser):
    """One uncompressed single-image OCI layout. Read or hash regular members; never extract to disk."""
    seen={}; meta={}
    def obj(b):
        return parser(b)
    # Inspect fixed regular headers only. PAX/longname/sparse extensions must never allocate
    # attacker-controlled header payloads before the per-member size and type checks.
    while True:
        head=f.read(512)
        ok(len(head)==512)
        if not any(head):
            tail=f.read(20481); ok(512<=len(tail)<=19968 and len(tail)%512==0 and not any(tail) and not f.read(1))
            break
        ok(len(seen)<256 and head[156:157] in (b"0",b"\0") and head[257:265] in (b"ustar  \0",b"ustar\x0000"))
        m=tarfile.TarInfo.frombuf(head,"ascii","strict")
        name=m.name; ok(not m.linkname and 0<m.size<=4*1024**3 and name not in seen)
        blob=re.fullmatch(r"blobs/sha256/([0-9a-f]{64})",name)
        ok(blob is not None or name in {"index.json","oci-layout"})
        if name in ("index.json","oci-layout","blobs/sha256/"+record["manifestDigest"][7:],"blobs/sha256/"+record["configDigest"][7:]):
            ok(m.size<=2*1024*1024)
            data=f.read(m.size); ok(len(data)==m.size); summed=H(data); meta[name]=obj(data)
        else:
            dig=hashlib.sha256(); remaining=m.size
            while remaining:
                block=f.read(min(1024*1024,remaining)); ok(bool(block)); dig.update(block); remaining-=len(block)
            summed=dig.hexdigest()
        pad=(-m.size)%512
        ok(f.read(pad)==bytes(pad) and (not blob or blob[1]==summed))
        seen[name]=(summed,m.size)
    ok(meta["oci-layout"]=={"imageLayoutVersion":"1.0.0"} and seen["index.json"][0]==record["indexSha256"])
    index=meta["index.json"]; ok(index.get("schemaVersion")==2 and index.get("mediaType",INDEX)==INDEX
                              and len(index["manifests"])==1)
    desc=index["manifests"][0]; man=record["manifestDigest"]; cfg=record["configDigest"]
    def member(d,mt):
        ok(d["mediaType"]==mt and type(d["size"]) is int and isinstance(d["digest"],str) and re.fullmatch("sha256:[0-9a-f]{64}",d["digest"]))
        path="blobs/sha256/"+d["digest"][7:]; ok(seen[path]==(d["digest"][7:],d["size"])); return path
    arch=record["platform"].split("/")[1]; mp=member(desc,MANIFEST)
    ok(desc["digest"]==man and desc.get("platform")=={"os":"linux","architecture":arch})
    m=meta[mp]; ok(m.get("schemaVersion")==2 and m.get("mediaType")==MANIFEST and m["config"]["digest"]==cfg)
    cp=member(m["config"],CONFIG); conf=meta[cp]; ok(conf["os"]=="linux" and conf["architecture"]==arch)
    needed={"index.json","oci-layout",mp,cp}
    ok(isinstance(m["layers"],list) and 0<len(m["layers"])<=240)
    for layer in m["layers"]:
        typ=layer["mediaType"]; ok(typ in {"application/vnd.oci.image.layer.v1.tar","application/vnd.oci.image.layer.v1.tar+gzip","application/vnd.oci.image.layer.v1.tar+zstd"} and not layer.get("urls"))
        needed.add(member(layer,typ))
    ok(set(seen)==needed)

def verify(*, authority_raw, authority_pin, materials, refs, decision, scope_keys, roles, reader, parser, published, moment):
    ok(digest(authority_pin) and H(authority_raw)==authority_pin and set(refs)=={"authoritySha256","statementSha256","signatureSha256"}
       and refs["authoritySha256"]==authority_pin)
    authority=parser(authority_raw); raw=reader(refs["statementSha256"]); signature(authority,raw,reader(refs["signatureSha256"]))
    a=parser(raw); common={"kind","operator","authoritySha256","scope","ociIntegritySha256","liveAcceptanceSha256",
        "observedAt","root","environment","networkDenied","cleanScratchAndEnvironment","rawOutputsUnmodified","exitCodes","tools","database","images"}
    ok(set(a)==common and a["kind"]=="imbc-target-sca-execution.v1" and a["scope"]=={k:decision[k] for k in scope_keys}
       and a["operator"]==authority["operator"] and a["operator"]!=decision["securityOwner"] and a["authoritySha256"]==authority_pin
       and all(a[k]==decision[k] for k in ("ociIntegritySha256","liveAcceptanceSha256"))
       and all(a[k] is True for k in ("networkDenied","cleanScratchAndEnvironment","rawOutputsUnmodified"))
       and a["exitCodes"]==[0,0] and all(type(v) is int for v in a["exitCodes"]) and a["tools"]==TOOLS and set(a["images"])==ROLES)
    root=a["root"]; ok(isinstance(root,str) and len(root)<=220 and re.fullmatch(r"(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+",root) and a["environment"]==environment(root))
    from datetime import timedelta
    observed=moment(a["observedAt"],True); ok(published-timedelta(days=30)<=observed<=published)
    for d in TOOLS.values():
        reader(d["configSha256"])
    db=a["database"]
    ok(set(db)=={"expandedSha256","vendorEvidenceSha256","built","schemaVersion"} and re.fullmatch(r"v6\.\d+\.\d+",db["schemaVersion"])
       and published-timedelta(days=30)<=moment(db["built"])<=observed)
    reader(db["vendorEvidenceSha256"])
    fd=os.open(materials,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        with material(fd,db["expandedSha256"]) as f:
            header=f.read(100)
            ok(len(header)==100 and header[:16]==b"SQLite format 3\x00" and header[18] in (1,2) and header[19] in (1,2))
            page=int.from_bytes(header[16:18],"big"); page=65536 if page==1 else page
            ok(512<=page<=65536 and page&(page-1)==0 and os.fstat(f.fileno()).st_size%page==0)
        inputs=set()
        for role,r in a["images"].items():
            img=decision["images"][role]
            ok(set(r)=={"platform","manifestDigest","configDigest","archiveSha256","indexSha256","sbomSha256","rawScanSha256","syftArgv","grypeArgv","grypeStdout"}
               and all(img[k]==r[k] for k in ("manifestDigest","configDigest","sbomSha256","rawScanSha256")))
            ident=role=="identity"; external=ident and decision["identityMode"]=="external-realm"
            subject=decision["effectiveIdentity"] if ident else roles[role]
            platform=subject["platform"] if ident else decision["platform"]
            ok(r["platform"]==platform and all(r[k]==subject[k] for k in ("manifestDigest","configDigest"))
               and (external or r["indexSha256"]==roles[role]["indexSha256"]) and digest(r["indexSha256"])
               and digest(r["archiveSha256"]) and r["archiveSha256"] not in inputs)
            inputs.add(r["archiveSha256"])
            ok(all(r[k]==v for k,v in commands(root,role,platform,r["manifestDigest"],r["archiveSha256"]).items()))
            with material(fd,r["archiveSha256"]) as f: archive(f,r,parser)
            sbom=parser(reader(r["sbomSha256"]))["source"]
            ok(sbom["name"]=="imbc/"+role and sbom["version"]==r["manifestDigest"])
            native=parser(reader(r["rawScanSha256"]))["descriptor"]
            d=native["db"]["status"]
            ok(d["built"]==db["built"] and d["schemaVersion"]==db["schemaVersion"] and d["path"]==root+"/db/6/vulnerability.db"
               and d["valid"] is True and moment(db["built"])<=moment(native["timestamp"])<=observed)
    finally:
        os.close(fd)
    return {"authoritySha256":authority_pin,"statementSha256":refs["statementSha256"],"signatureSha256":refs["signatureSha256"],
            "dbSha256":db["expandedSha256"],"signedExecutionVerified":True}
