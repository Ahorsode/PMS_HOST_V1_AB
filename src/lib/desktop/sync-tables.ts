import { hasModulePermission, type FarmRole, type PermissionModule } from '@/lib/auth/module-permissions'

/**
 * The only tables and columns the desktop ever receives, by their database
 * names. Anything not listed is never sent: no password hashes, billing or
 * admin data. When a synced table gets a column the desktop needs, add it here
 * and to the desktop's own schema.
 */
type SyncTable = {
  columns: string[]
  /** Any one of these view permissions is enough; none means everyone on the farm. */
  anyOf?: PermissionModule[]
  /** Only the farm's owner and managers. */
  managersOnly?: true
  /** Columns sent as null unless the person may view finance. */
  money?: string[]
}

const cols = (list: string) => list.trim().split(/\s+/)

const PERMISSION_COLUMNS = ['finance', 'inventory', 'batches', 'sales', 'eggs', 'feeding', 'houses', 'mortality', 'health', 'customers', 'team']
  .flatMap((m) => [`can_view_${m}`, `can_edit_${m}`])

export const SYNC_TABLES: Record<string, SyncTable> = {
  farms: { columns: cols('id name location country capacity createdAt updatedAt userId subscriptionTier plan_type') },
  farm_members: { columns: cols('id farmId userId role access_paused_at createdAt updatedAt') },
  user_permissions: { columns: ['id', 'user_id', 'farm_id', ...PERMISSION_COLUMNS] },
  farm_settings: {
    columns: cols(`id farmId eggRecordReminderTime feedRecordReminderTime createdAt updatedAt currency growth_target_standard
      eggsPerCrate default_egg_unit allow_egg_unit_change default_egg_sort_mode allow_egg_sort_mode_change`),
  },
  sales_settings: {
    columns: cols('id farm_id allow_batch_override allow_worker_discounts default_discount_type created_at updated_at'),
  },
  // Every form needs the flocks and their houses, whatever else someone may see.
  houses: { columns: cols('id farmId name capacity currentTemperature currentHumidity userId createdAt updatedAt isIsolation') },
  batches: {
    columns: cols(`id status arrivalDate breedType createdAt currentCount houseId initialCount updatedAt userId farmId batchName
      carriage_inward growthTargetOverride growth_target initialCostActual initialCostCarriage initialCostOther
      initial_actual_cost initial_other_costs isolationCount type local_batch_id is_deleted deleted_at`),
    money: cols(`carriage_inward initialCostActual initialCostCarriage initialCostOther initial_actual_cost initial_other_costs`),
  },
  isolation_rooms: {
    anyOf: ['mortality', 'batches'],
    columns: cols('id farmId name capacity userId createdAt updatedAt'),
  },
  mortality: {
    anyOf: ['mortality', 'batches'],
    columns: cols('id batchId count reason logDate userId createdAt category farmId sub_category isolation_room_id type is_deleted deleted_at'),
  },
  egg_categories: {
    anyOf: ['eggs', 'batches', 'sales', 'inventory'],
    columns: cols('id farmId name description createdAt isStockInternal sellingPrice unitSize updatedAt'),
  },
  egg_production: {
    anyOf: ['eggs', 'batches', 'sales'],
    columns: cols(`id batchId eggsCollected logDate userId createdAt farmId categoryId cratesCollected eggsRemaining qualityGrade
      unusableCount isSorted largeCount mediumCount smallCount is_deleted deleted_at`),
  },
  inventory: {
    anyOf: ['inventory', 'feeding', 'health', 'sales', 'batches'],
    columns: cols(`id itemName stockLevel unit category userId createdAt updatedAt farmId reorderLevel costPerUnit usageType
      eggCategoryId supplierId is_deleted deleted_at`),
  },
  feed_formulations: {
    anyOf: ['feeding'],
    columns: cols('id farmId name notes createdAt updatedAt targetLivestock type stockLevel'),
  },
  feed_formulation_ingredients: { anyOf: ['feeding'], columns: cols('id formulationId inventoryId quantity unit') },
  daily_feeding_logs: {
    anyOf: ['feeding', 'batches'],
    columns: cols('id batch_id feed_type_id amount_consumed log_date user_id farmId formulation_id is_deleted deleted_at'),
  },
  weight_records: { anyOf: ['batches'], columns: cols('id batchId averageWeight logDate userId farmId createdAt') },
  vaccination_schedules: {
    anyOf: ['health', 'batches'],
    columns: cols('id batchId vaccineName scheduledDate status notes quantity usageType unit farmId'),
  },
  medication_schedules: {
    anyOf: ['health', 'batches'],
    columns: cols('id batchId medicationName scheduledDate status notes quantity usageType unit farmId'),
  },
  customers: { anyOf: ['customers', 'sales'], columns: cols('id farmId name phone email address createdAt updatedAt balanceOwed') },
  suppliers: { anyOf: ['customers', 'inventory'], columns: cols('id farmId name phone email address createdAt updatedAt balanceOwed') },
  orders: {
    anyOf: ['sales', 'finance'],
    columns: cols(`id farmId customerId invoice_number subtotal_amount tax_amount totalAmount currency status discountAmount
      payment_method payment_reference payment_account_name cash_received created_at order_date paid_at updated_at user_id
      is_deleted deleted_at`),
  },
  order_items: {
    anyOf: ['sales', 'finance'],
    columns: cols(`id orderId description quantity unitPrice totalPrice inventoryId livestockId egg_allocation_mode egg_batch_id
      line_discount_amount line_discount_type`),
  },
  order_item_batch_allocations: {
    anyOf: ['sales', 'finance'],
    columns: cols('id order_item_id batch_id farm_id eggs_used revenue_amount created_at updated_at'),
  },
  expenses: {
    anyOf: ['finance'],
    columns: cols(`id farmId user_id amount category description expense_date created_at updated_at batch_id supplierId
      is_deleted deleted_at`),
  },
  expense_allocations: {
    anyOf: ['finance'],
    columns: cols('id expense_id batch_id farm_id allocated_amount allocation_percentage created_at'),
  },
  financial_transactions: {
    anyOf: ['finance'],
    columns: cols(`id farm_id user_id order_id customer_id type category amount deposit_amount outstanding_credit payment_status
      payment_method reference_num transaction_date description is_deleted deleted_at settled_at created_at updated_at`),
  },
  audit_logs: {
    managersOnly: true,
    columns: cols('id table_name record_id attribute_name old_value new_value reason user_id farm_id created_at action_type description metadata'),
  },
  delete_logs: { managersOnly: true, columns: cols('id user_id farm_id table_name deleted_data_csv deleted_at reason') },
}

const isManager = (who: FarmRole) => who.isFarmOwner || who.role === 'MANAGER'

export function readableTables(who: FarmRole) {
  return Object.keys(SYNC_TABLES).filter((name) => {
    const table = SYNC_TABLES[name]
    if (table.managersOnly) return isManager(who)
    return !table.anyOf || table.anyOf.some((module) => hasModulePermission(who, module, 'view'))
  })
}

/** The columns of a table that must be blanked for this person. */
export function hiddenColumns(who: FarmRole, name: string) {
  const { money } = SYNC_TABLES[name]
  return money && !hasModulePermission(who, 'finance', 'view') ? money : []
}

/** Contact details and other people's rights go only to those who may view the team. */
export const canSeeTeam = (who: FarmRole) => hasModulePermission(who, 'team', 'view')
