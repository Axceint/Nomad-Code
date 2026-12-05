// Mint an access link:  RELAY_SECRET=... npm run token -- <project> [days]
import { checkSecret, signToken } from './auth.ts'
import { isValidRoom } from '../../packages/sync/src/room.ts'

const [room, days = '7'] = process.argv.slice(2)
const secret = process.env.RELAY_SECRET ?? ''
const ttlDays = Number(days)

if (!room || !isValidRoom(room) || !(ttlDays > 0 && ttlDays <= 365)) {
  console.error('usage: RELAY_SECRET=<secret> npm run token -- <project> [days, 1-365, default 7]')
  console.error('project: 1-64 letters, digits, dots, dashes or underscores')
  process.exit(1)
}
try {
  checkSecret(secret)
} catch (err) {
  console.error((err as Error).message)
  process.exit(1)
}

const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
// The token goes in the URL fragment: browsers never send it to the app server or put it in its logs.
console.log(`${appUrl}/?project=${room}#token=${signToken(secret, room, Math.round(ttlDays * 86400))}`)
