export type PermissionModule =
  | 'finance' | 'inventory' | 'batches' | 'sales' | 'eggs' | 'feeding'
  | 'houses' | 'mortality' | 'health' | 'customers' | 'team'

const PERMISSION_KEYS = {
  finance: ['canViewFinance', 'canEditFinance'],
  inventory: ['canViewInventory', 'canEditInventory'],
  batches: ['canViewBatches', 'canEditBatches'],
  sales: ['canViewSales', 'canEditSales'],
  eggs: ['canViewEggs', 'canEditEggs'],
  feeding: ['canViewFeeding', 'canEditFeeding'],
  houses: ['canViewHouses', 'canEditHouses'],
  mortality: ['canViewMortality', 'canEditMortality'],
  health: ['canViewHealth', 'canEditHealth'],
  customers: ['canViewCustomers', 'canEditCustomers'],
  team: ['canViewTeam', 'canEditTeam'],
} as const

export type FarmRole = {
  role: string | null | undefined
  isFarmOwner: boolean
  permissions: Record<string, unknown> | null
}

/** Whether someone may view or edit a module: owners and managers always, other staff by their UserPermission. */
export function hasModulePermission({ role, isFarmOwner, permissions }: FarmRole, module: PermissionModule, action: 'view' | 'edit') {
  if (isFarmOwner) return true
  if (!role) return false
  if (role === 'MANAGER') return true

  const [viewKey, editKey] = PERMISSION_KEYS[module]
  if (action === 'view') return !!permissions?.[viewKey] || !!permissions?.[editKey]
  return !!permissions?.[editKey]
}
