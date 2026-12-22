type OwnedModel = 'livestock' | 'house' | 'inventory' | 'customer'

type OwnershipClient = Record<
  OwnedModel,
  { findFirst(args: { where: { id: string; farmId: string }; select: { id: true } }): Promise<{ id: string } | null> }
>

/**
 * Record ids arrive from the client, so check that one belongs to the active
 * farm before linking to it. Returns true when no id was given. Suppliers have
 * their own helper in `lib/suppliers/supplier-ownership.ts`.
 */
export async function belongsToFarm(
  client: unknown,
  model: OwnedModel,
  farmId: string,
  id: string | null | undefined,
) {
  if (!id) return true
  const record = await (client as OwnershipClient)[model].findFirst({
    where: { id, farmId },
    select: { id: true },
  })
  return !!record
}
