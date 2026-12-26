import { SESSION, config, cookie } from '@/lib/github'

export async function POST() {
  const cfg = config()
  return new Response(null, { status: 204, headers: cfg ? { 'Set-Cookie': cookie(cfg, SESSION, '', 0) } : {} })
}
