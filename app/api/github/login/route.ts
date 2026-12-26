import { randomBytes } from 'node:crypto'
import { OAUTH, config, cookie, pkceChallenge, seal, type OAuthState } from '@/lib/github'
import { repoIdOf } from '@/packages/sync/src/room'

/** Sends the browser to GitHub. `?next=gh-<id>` is the project to open afterwards. */
export async function GET(req: Request) {
  const cfg = config()
  if (!cfg) return new Response('GitHub is not set up on this server', { status: 404 })
  const next = new URL(req.url).searchParams.get('next') ?? ''
  const oauth: OAuthState = {
    state: randomBytes(24).toString('base64url'),
    verifier: randomBytes(32).toString('base64url'),
    // Only ever a project name, so the sign-in link can't be used to send someone to another site.
    next: repoIdOf(next) ? next : '',
  }
  const query = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: `${cfg.appUrl}/api/github/callback`,
    state: oauth.state,
    code_challenge: pkceChallenge(oauth.verifier),
    code_challenge_method: 'S256',
  })
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${cfg.web}/login/oauth/authorize?${query}`,
      'Set-Cookie': cookie(cfg, OAUTH, seal(cfg.secret, OAUTH, oauth, 600), 600),
      'Cache-Control': 'no-store',
    },
  })
}
