import { HttpError, MAX_BLOBS_PER_REQUEST, jsonBody, readBlobs, signedIn, writableRepo } from '@/lib/github'

export const POST = signedIn(async ({ cfg, session, req, id }) => {
  const shas = await jsonBody(req)
  if (!Array.isArray(shas) || shas.length > MAX_BLOBS_PER_REQUEST || !shas.every((s) => typeof s === 'string' && /^[0-9a-f]{40,64}$/.test(s))) {
    throw new HttpError(400, 'Malformed request')
  }
  return readBlobs(cfg, session.token, await writableRepo(cfg, session.token, id), shas)
})
