import { commit, jsonBody, parseCommit, signedIn, writableRepo } from '@/lib/github'

export const POST = signedIn(async ({ cfg, session, req, id }) => {
  const request = parseCommit(await jsonBody(req))
  return commit(cfg, session.token, await writableRepo(cfg, session.token, id), request)
})
