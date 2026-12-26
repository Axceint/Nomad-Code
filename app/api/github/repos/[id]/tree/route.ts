import { readTree, signedIn, writableRepo } from '@/lib/github'

export const GET = signedIn(async ({ cfg, session, id }) => readTree(cfg, session.token, await writableRepo(cfg, session.token, id)))
