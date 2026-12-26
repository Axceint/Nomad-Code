import { listRepos, signedIn } from '@/lib/github'

export const GET = signedIn(({ cfg, session }) => listRepos(cfg, session.token))
