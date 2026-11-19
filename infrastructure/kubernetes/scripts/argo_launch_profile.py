"""One narrow desired-state profile. New command, env source or mount shapes need a separate review."""
import re

class Rejected(Exception):
    pass

def ok(test):
    if not test:
        raise Rejected()

IMAGE = {
    "api": (["/sbin/tini","--"],["node","dist/main.js"],"/app"),
    "identity": (["/opt/keycloak/bin/kc.sh"],[], "/"),
    "renderer": (["node","/app/renderer.mjs"],[], "/"),
    "web": (["/docker-entrypoint.sh"],["nginx","-g","daemon off;"],"/"),
}
PATH_DEFAULT = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
# Unqualified OCI defaults may redirect the loader, TLS or interpreter without any Pod env.
IMAGE_ENV = {
    "api": ("node", {"PATH":PATH_DEFAULT,"NODE_VERSION":"26.13.1","NODE_ENV":"production"}),
    "renderer": ("1000:1000", {"PATH":"/usr/local/sbin:/usr/local/bin:/usr/bin:/usr/sbin:/sbin:/bin",
                              "SSL_CERT_FILE":"/etc/ssl/certs/ca-certificates.crt"}),
    "identity": ("1000", {"PATH":PATH_DEFAULT,"LANG":"C.UTF-8","JAVA_HOME":"/usr/lib/jvm/java-21-amazon-corretto","KC_RUN_IN_CONTAINER":"true"}),
    "web": ("101", {"PATH":PATH_DEFAULT,"NGINX_VERSION":"1.30.6","PKG_RELEASE":"1","DYNPKG_RELEASE":"1","NJS_VERSION":"1.0.2","NJS_RELEASE":"1"}),
}
APP_CONFIG = set("PUBLIC_URL PORT WORKER_HEALTH_PORT LOG_LEVEL DATABASE_POOL_MAX PGBOSS_SCHEMA VALKEY_URL S3_ENDPOINT S3_REGION S3_BUCKET_FILES S3_BUCKET_EXPORTS SESSION_COOKIE_NAME DEVICE_COOKIE_NAME UPLOAD_CONCURRENCY UPLOAD_CONCURRENCY_PER_ACCOUNT MAIL_FROM ADATA_MONTHLY_LIMIT ADATA_AUTOMATIC_DISPATCH_ENABLED".split())
APP_SECRET = set("DATABASE_URL S3_ACCESS_KEY S3_SECRET_KEY OIDC_CLIENT_SECRET KEYCLOAK_ADMIN_CLIENT_SECRET SESSION_SECRET SMTP_URL".split())
SOCKET = "/run/imbc-renderer"
RENDER = "technical-requirements-renderer"

def image_defaults(role, conf):
    ent,cmd,work=IMAGE[role]
    user,environment=IMAGE_ENV[role]
    expected=sorted(k+"="+v for k,v in environment.items())
    return (isinstance(conf.get("Env"),list) and all(isinstance(v,str) for v in conf["Env"]) and sorted(conf["Env"])==expected
            and conf.get("User")==user and conf.get("Entrypoint")==ent and (conf.get("Cmd")==cmd or (not cmd and conf.get("Cmd") is None)) and (conf.get("WorkingDir") or "/")==work
            and not conf.get("Volumes") and not conf.get("OnBuild"))

def dir_shapes(workload):
    # All permitted volumes are fresh emptyDir from the reviewed workload shape.
    if workload=="imbc-str-api":
        return {"api-temp":("256Mi",""),"renderer-socket":("1Mi","Memory"),"renderer-temp":("64Mi","Memory")}, {
            "api":{"api-temp":("/tmp",False),"renderer-socket":(SOCKET,True)},
            RENDER:{"renderer-temp":("/tmp",False),"renderer-socket":(SOCKET,False)}}
    if workload=="imbc-keycloak":
        return {"identity-temp":("64Mi",""),"identity-data":("256Mi","")},{"keycloak":{"identity-temp":("/tmp",False),"identity-data":("/opt/keycloak/data",False)}}
    name=workload.removeprefix("imbc-")
    size={"api":"256Mi","worker":"512Mi","web":"64Mi"}[name]
    return {"temp":(size,"")},{name:{"temp":("/tmp",False)}}

def plain_ref(e, source, obj_name):
    return e=={"name":e["name"],"valueFrom":{source:{"name":obj_name,"key":e["name"]}}}

def env(c, name, workload, data, route):
    entries=c.get("env",[])
    ok(isinstance(entries,list) and len(entries)<=96 and len({e["name"] for e in entries})==len(entries))
    # Renderer already has an exact one-element env contract. Web needs no overrides.
    if name==RENDER: return
    if name=="web": ok(not entries);return
    app=name in ("api","worker")
    if app:
        fixed={**route,"NODE_ENV":"production","DEPLOYMENT_ENV":"production","DEV_FIXED_OTP_ENABLED":"false",
               "PROCESS_ROLE":name,"COOKIE_SECURE":"true","OIDC_CLIENT_ID":"imbc-bff","KEYCLOAK_ADMIN_CLIENT_ID":"imbc-admin-api"}
        if workload=="imbc-str-api": fixed["TECHNICAL_REQUIREMENTS_RENDERER_SOCKET"]=SOCKET+"/pages.sock"
        required=set(fixed)|APP_SECRET|{"PUBLIC_URL","S3_ENDPOINT"}
    else:
        origin=route["OIDC_INTERNAL_URL"]; issuer=route["OIDC_ISSUER"]
        base=issuer[len(origin):].split("/realms/")[0]
        fixed={"KC_DB":"postgres","KC_HTTP_ENABLED":"true","KC_HTTP_RELATIVE_PATH":base or "/",
               "KC_HOSTNAME":origin+base,"KC_PROXY_HEADERS":"xforwarded","KC_HOSTNAME_BACKCHANNEL_DYNAMIC":"false"}
        required=set(fixed)|{"KC_DB_URL","KC_DB_USERNAME","KC_DB_PASSWORD"}
    for e in entries:
        k=e["name"]
        if k in fixed:
            ok(e=={"name":k,"value":fixed[k]} or (plain_ref(e,"configMapKeyRef","imbc-config") and data.get(k)==fixed[k]))
        elif app and k in APP_CONFIG:
            ok(plain_ref(e,"configMapKeyRef","imbc-config") and isinstance(data.get(k),str) and data[k] and "$(" not in data[k])
        elif app and k in APP_SECRET:
            ok(plain_ref(e,"secretKeyRef","imbc-"+name+"-runtime"))
        elif name=="worker" and k=="ADATA_API_TOKEN":
            ok(plain_ref(e,"secretKeyRef","imbc-worker-sources"))
        elif name=="keycloak" and k in {"KC_DB_URL","KC_DB_USERNAME","KC_DB_PASSWORD"}:
            ok(plain_ref(e,"secretKeyRef","imbc-keycloak-db"))
        else: raise Rejected()
    ok(required<={e["name"] for e in entries})

def verify(workload,pod,data,route):
    # A closed set also excludes DNS/hostname overrides, injected containers, runtime classes and unreviewed pod facilities.
    allowed_pod={"containers","volumes","serviceAccountName","automountServiceAccountToken","nodeSelector","securityContext",
                 "enableServiceLinks","terminationGracePeriodSeconds","dnsPolicy","hostNetwork","hostPID","hostIPC","shareProcessNamespace"}
    ok(set(pod)<=allowed_pod and pod.get("enableServiceLinks") is False and pod.get("dnsPolicy","ClusterFirst")=="ClusterFirst")
    sc=pod.get("securityContext",{})
    ok(set(sc)<={"runAsNonRoot","runAsUser","runAsGroup","fsGroup","fsGroupChangePolicy","seccompProfile"}
       and sc.get("runAsNonRoot",True) is True and all(type(sc[k]) is int and sc[k]>0 for k in ("runAsUser","runAsGroup","fsGroup") if k in sc)
       and sc.get("seccompProfile",{"type":"RuntimeDefault"})=={"type":"RuntimeDefault"})
    volumes,mounts=dir_shapes(workload); actual=pod.get("volumes",[])
    ok(isinstance(actual,list) and len(actual)==len(volumes) and {v["name"] for v in actual}==set(volumes))
    for v in actual:
        size,medium=volumes[v["name"]]; ok(set(v)=={"name","emptyDir"} and v["emptyDir"]==({"sizeLimit":size,"medium":medium} if medium else {"sizeLimit":size}))
    for c in pod["containers"]:
        name=c["name"]
        ok(set(c)<={"name","image","imagePullPolicy","command","args","env","ports","resources","securityContext",
                    "volumeMounts","startupProbe","readinessProbe","livenessProbe","stdin","tty"}
           and c.get("stdin",False) is False and c.get("tty",False) is False)
        # No shell wrappers, free arguments, working-directory overrides, lifecycle hooks or bulk/indirect env imports.
        if name==RENDER: ok(c.get("command")==["/app/renderer-with-lock.sh"] and not c.get("args"))
        else:
            ok(not c.get("command"))
            if name=="worker": ok(c.get("args")==["node","dist/worker.js"])
            elif name=="keycloak": ok(c.get("args")==["start","--optimized"])
            elif name=="api": ok((c.get("args") or []) in ([],["node","dist/main.js"]))
            else: ok(not c.get("args"))
        env(c,name,workload,data,route)
        scm=c["securityContext"]
        ok(set(scm)<={"allowPrivilegeEscalation","readOnlyRootFilesystem","capabilities","runAsUser","runAsGroup","runAsNonRoot","seccompProfile","procMount","privileged"}
           and scm.get("runAsNonRoot",True) is True and all(type(scm[k]) is int and scm[k]>0 for k in ("runAsUser","runAsGroup") if k in scm)
           and scm.get("procMount","Default")=="Default"
           and (name==RENDER or scm.get("seccompProfile",{"type":"RuntimeDefault"})=={"type":"RuntimeDefault"}))
        actual=c.get("volumeMounts",[]); want=mounts[name]
        ok(len(actual)==len(want) and {m["name"] for m in actual}==set(want))
        for m in actual:
            p,ro=want[m["name"]]; ok(set(m)<={"name","mountPath","readOnly"} and m["mountPath"]==p and m.get("readOnly",False) is ro)
        resources=c.get("resources",{})
        ok(set(resources)<={"requests","limits"} and all(set(v)<={"cpu","memory","ephemeral-storage"} for v in resources.values()))
        for p in c.get("ports",[]):
            ok(set(p)<={"name","containerPort","protocol"} and p.get("protocol","TCP")=="TCP")
        for key in ("startupProbe","readinessProbe","livenessProbe"):
            if key not in c: continue
            probe=c[key]; allowed={"periodSeconds","timeoutSeconds","successThreshold","failureThreshold","initialDelaySeconds","terminationGracePeriodSeconds"}
            actions=set(probe)-allowed; ok(actions in ({"httpGet"},{"tcpSocket"}))
            action=next(iter(actions)); spec=probe[action]
            ok(set(spec)<=({"path","port","scheme"} if action=="httpGet" else {"port"}) and "port" in spec
               and (action!="httpGet" or spec.get("scheme","HTTP") in ("HTTP","HTTPS") and re.fullmatch(r"/[A-Za-z0-9_/-]*",spec.get("path","/"))))
