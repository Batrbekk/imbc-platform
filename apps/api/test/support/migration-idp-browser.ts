import { createHash, randomBytes } from 'node:crypto';

/** Exercise only Keycloak's owned loopback browser forms; a callback outside loopback is observed, never followed. */
export async function completeMigrationIdpSignIn(base: string, link: string, email: string): Promise<void> {
  const origin = new URL(base).origin;
  if (origin !== base || new URL(base).hostname !== '127.0.0.1' || !email.endsWith('.local'))
    throw new Error('Migration fixture is not local');
  const callback = 'http://imbc.local/api/auth/login';
  const password = 'Aa1!' + randomBytes(24).toString('base64url');
  const run = () => {
    const cookies = new Map<string, string>();
    return async (input: string, values?: Record<string, string>) => {
      let url = new URL(input, base);
      for (let i = 0; i < 12; i++) {
        if (url.origin !== origin) {
          if (url.origin + url.pathname !== callback) throw new Error('Unexpected Keycloak fixture callback');
          return { callback: url, html: '' };
        }
        const response = await fetch(url, {
          redirect: 'manual',
          signal: AbortSignal.timeout(10000),
          method: values ? 'POST' : 'GET',
          body: values ? new URLSearchParams(values) : undefined,
          headers: cookies.size ? { cookie: [...cookies].map(([k,v])=>k+'='+v).join('; ') } : {},
        });
        for (const entry of response.headers.getSetCookie()) {
          const first = entry.split(';', 1)[0]!, separator = first.indexOf('=');
          if (separator > 0) cookies.set(first.slice(0,separator), first.slice(separator+1));
        }
        const next = response.headers.get('location');
        if ([301,302,303,307,308].includes(response.status) && next) {
          url = new URL(next, url);
          if ([301,302,303].includes(response.status)) values = undefined;
        } else {
          if (!response.ok) throw new Error('Keycloak browser fixture response: '+response.status);
          return { callback: null, html: await response.text() };
        }
      }
      throw new Error('Keycloak browser fixture exceeded redirect limit');
    };
  };
  const readField = (html: string, field: string) => {
    const lhs=field==='pageId'?String.raw`\bkcContext\.pageId\s*=\s*`:'(?:["\x27]?'+field+'["\x27]?)\\s*:\\s*';
    const found=html.match(new RegExp(lhs+'("(?:[^"\\\\]|\\\\.)*")'));
    if (!found) throw new Error('Missing branded Keycloak context field: '+field);
    return JSON.parse(found[1]!.replace(/\\x([a-f0-9]{2})/gi,'\\u00$1')) as string;
  };
  const setup=run(),landing=await setup(link);
  const page=readField(landing.html,'pageId');
  const form=page==='info.ftl'?await setup(readField(landing.html,'actionUri')):landing;
  const formPage=readField(form.html,'pageId');
  if (formPage!=='login-update-password.ftl')
    throw new Error('Keycloak fixture did not present the password form: '+(/^[a-z-]+\.ftl$/.test(formPage)?formPage:'unknown'));
  const complete=await setup(readField(form.html,'loginAction'),{
    'password-new':password,'password-confirm':password,'logout-sessions':'on',
  });
  if (!complete.callback && readField(complete.html,'pageId')!=='info.ftl')
    throw new Error('Keycloak fixture did not complete password setup');

  const login=run(),state=randomBytes(12).toString('hex'),verifier=randomBytes(32).toString('base64url');
  const authorize=new URL('/realms/migration-local/protocol/openid-connect/auth',base);
  authorize.search=new URLSearchParams({
    client_id:'imbc-bff',redirect_uri:callback,response_type:'code',scope:'openid',state,
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',
  }).toString();
  const signIn=await login(authorize.toString());
  if (readField(signIn.html,'pageId')!=='login.ftl') throw new Error('Expected fresh Keycloak login form');
  const authenticated=await login(readField(signIn.html,'loginAction'),{username:email,password});
  if (authenticated.callback?.searchParams.get('state')!==state || !authenticated.callback?.searchParams.get('code'))
    throw new Error('Keycloak did not issue an authorization code for the migrated account');
}
