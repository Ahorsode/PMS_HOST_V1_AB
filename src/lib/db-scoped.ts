import prisma from '@/lib/db'
import { desktopScope } from '@/lib/desktop/action-scope'

/**
 * The database for server actions that a desktop's pushed changes also run.
 * The ordinary client, except inside a desktop scope, where it is the pushed
 * change's transaction (see `lib/desktop/action-scope.ts`).
 */
const scoped: typeof prisma = new Proxy(prisma, {
  get(target, prop) {
    const scope = desktopScope()
    return Reflect.get(scope ? scope.db : target, prop)
  },
})

export default scoped
