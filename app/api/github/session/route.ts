import { SESSION, config, readCookie, unseal, type Session } from '@/lib/github'

/** Whether this server is connected to GitHub, and who is signed in. */
export async function GET(req: Request) {
  const cfg = config()
  const session = cfg && unseal<Session>(cfg.secret, SESSION, readCookie(req, SESSION))
  return Response.json(
    { enabled: !!cfg, login: session?.login ?? null, installUrl: cfg && `${cfg.web}/apps/${encodeURIComponent(cfg.slug)}/installations/new` },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
