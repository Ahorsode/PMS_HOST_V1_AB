import type { FarmRole } from '@/lib/auth/module-permissions'

/** Who is acting, on which farm, inside which database transaction. */
export type ServiceContext = FarmRole & {
  userId: string
  farmId: string
  membershipRole: string | null
  // The extended client's transaction type does not cover raw `tx` from $withFarmContext.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any
}

/** A refusal the person should read, as opposed to something breaking. */
export class ServiceError extends Error {
  constructor(
    message: string,
    readonly code: 'FORBIDDEN' | 'INVALID' | 'NOT_FOUND' = 'INVALID',
  ) {
    super(message)
    this.name = 'ServiceError'
  }
}
