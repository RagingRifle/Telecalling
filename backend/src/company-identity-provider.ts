import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

export const companyProvider = z.enum(['google', 'microsoft']);
export const googleDomain = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/);
export const directoryId = z.uuid().transform(value => value.toLowerCase()).refine(value => value !== '9188040d-6c67-4c5b-b112-36a304b66dad', 'Choose a Microsoft Entra work directory');
export type CompanyConnection = { provider: z.infer<typeof companyProvider>; organization: string; clientId: string; clientSecret: string; redirectUri: string };

const endpoint = (connection: CompanyConnection) => {
  const microsoft = 'https://login.microsoftonline.com/' + connection.organization;
  return connection.provider === 'google'
    ? { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
      keys: 'https://www.googleapis.com/oauth2/v3/certs', issuer: ['https://accounts.google.com', 'accounts.google.com'] }
    : { authorize: microsoft + '/oauth2/v2.0/authorize', token: microsoft + '/oauth2/v2.0/token', keys: microsoft + '/discovery/v2.0/keys', issuer: [microsoft + '/v2.0'] };
};

export function companyAuthorization(connection: CompanyConnection, input: { state: string; nonce: string; challenge: string; email?: string }) {
  const url = new URL(endpoint(connection).authorize);
  url.search = new URLSearchParams({
    response_type: 'code', client_id: connection.clientId, redirect_uri: connection.redirectUri,
    scope: connection.provider === 'google' ? 'openid email' : 'openid profile', state: input.state, nonce: input.nonce,
    code_challenge: input.challenge, code_challenge_method: 'S256', prompt: 'select_account',
    ...(connection.provider === 'google' ? { hd: connection.organization } : { response_mode: 'query' }),
    ...(input.email ? { login_hint: input.email } : {}),
  }).toString();
  return url.href;
}

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const tokenResponse = z.object({ id_token: z.string().min(1).max(32768) });

export async function companyIdentity(connection: CompanyConnection, code: string, verifier: string, nonce: string) {
  const provider = endpoint(connection);
  const response = await fetch(provider.token, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ code, code_verifier: verifier, grant_type: 'authorization_code',
      client_id: connection.clientId, client_secret: connection.clientSecret, redirect_uri: connection.redirectUri }),
  }).catch(() => { throw new BadGatewayException('The identity provider could not be reached'); });
  const token = tokenResponse.safeParse(await response.json().catch(() => null));
  if (!response.ok || !token.success) throw new ForbiddenException('The identity provider could not authorize this sign-in');
  let keys = keySets.get(provider.keys);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(provider.keys), { timeoutDuration: 5000 });
    // Keep the cache bounded across configured Entra directories.
    if (keySets.size >= 100) keySets.delete(keySets.keys().next().value!);
    keySets.set(provider.keys, keys);
  }
  let verified;
  try {
    verified = await jwtVerify(token.data.id_token, keys, {
      issuer: provider.issuer, audience: connection.clientId, algorithms: ['RS256'],
      requiredClaims: ['aud', 'iss', 'iat', 'exp', 'sub', 'nonce'], clockTolerance: 10, maxTokenAge: '10 minutes',
    });
  } catch { throw new ForbiddenException('The provider identity could not be verified'); }
  const { payload, protectedHeader } = verified;
  if (payload.nonce !== nonce || payload.aud !== connection.clientId || (payload.azp !== undefined && payload.azp !== connection.clientId)) {
    throw new ForbiddenException('The provider identity could not be verified');
  }
  if (connection.provider === 'google') {
    const address = z.email().safeParse(payload.email);
    if (payload.hd !== connection.organization || payload.email_verified !== true || !address.success || typeof payload.sub !== 'string' || !payload.sub) {
      throw new ForbiddenException('Sign in with an account in the configured Google Workspace domain');
    }
    return { subject: payload.sub, email: address.data.toLowerCase() };
  }
  const oid = z.uuid().safeParse(payload.oid);
  const signingKey = keys.jwks()?.keys.find(key => (key as { kid?: string }).kid === protectedHeader.kid && key.kty === 'RSA') as { issuer?: string } | undefined;
  const issuer = signingKey?.issuer?.replace('{tenantid}', connection.organization);
  if (!oid.success || payload.tid !== connection.organization || (issuer && issuer !== provider.issuer[0])) {
    throw new ForbiddenException('Sign in with an account in the configured Microsoft Entra directory');
  }
  return { subject: oid.data.toLowerCase(), email: undefined };
}
