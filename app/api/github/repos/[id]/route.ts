import { signedIn, writableRepo } from '@/lib/github'
import { repoRoom } from '@/packages/sync/src/room'
import { signToken } from '@/server/src/auth'

/** Short, because it is also how long someone removed from the repository can stay connected. */
const TOKEN_SECONDS = 3600

/** Opens a repository: checks write access with GitHub, then grants the matching relay project. */
export const GET = signedIn(async ({ cfg, session, id }) => {
  const repo = await writableRepo(cfg, session.token, id)
  return { repo, login: session.login, token: signToken(cfg.secret, repoRoom(repo.id), TOKEN_SECONDS) }
})
