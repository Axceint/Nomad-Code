import { OAUTH, SESSION, config, cookie, gh, readCookie, seal, unseal, type OAuthState, type Session } from '@/lib/github'

/** GitHub sends the browser back here with a one-time code, exchanged for that person's token. */
export async function GET(req: Request) {
  const cfg = config()
  if (!cfg) return new Response('GitHub is not set up on this server', { status: 404 })
  const query = new URL(req.url).searchParams
  const oauth = unseal<OAuthState>(cfg.secret, OAUTH, readCookie(req, OAUTH))
  const headers = new Headers({ 'Cache-Control': 'no-store' })
  headers.append('Set-Cookie', cookie(cfg, OAUTH, '', 0))
  const back = (path: string) => {
    headers.set('Location', cfg.appUrl + path)
    return new Response(null, { status: 302, headers })
  }

  const code = query.get('code')
  // The state proves this browser started the sign-in, so nobody can be signed in to someone else's account.
  if (!oauth || !code || query.get('state') !== oauth.state) return back('/?signin=failed')
  try {
    const res = await fetch(`${cfg.web}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: cfg.clientId, client_secret: cfg.clientSecret, code,
        redirect_uri: `${cfg.appUrl}/api/github/callback`, code_verifier: oauth.verifier,
      }),
      signal: AbortSignal.timeout(30_000),
    })
    // A refused code comes back as 200 with an `error` field.
    const { access_token: token, expires_in: ttl = 28_800, error } = await res.json()
    if (!token) throw new Error(`token exchange refused: ${error}`)
    const { login } = (await (await gh(cfg, token, '/user')).json()) as { login: string }
    const session: Session = { token, login }
    headers.append('Set-Cookie', cookie(cfg, SESSION, seal(cfg.secret, SESSION, session, ttl), ttl))
    return back(oauth.next ? `/?project=${oauth.next}` : '/')
  } catch (err) {
    console.error('GitHub sign-in:', (err as Error).message)
    return back('/?signin=failed')
  }
}
